import Foundation
import HealthKit

// The JSON the server's /ingest endpoint accepts.

struct Reading: Encodable, Sendable {
    let metric: String
    let start: String
    let end: String
    let value: Double
    let unit: String?
    let source: String
}

struct Session: Encodable, Sendable {
    let type: String
    let start: String
    let end: String
    let minutes: Double
    let source: String
}

struct Batch: Encodable, Sendable {
    var samples: [Reading] = []
    var workouts: [Session] = []
}

/// One Apple Health quantity the server cares about. Everything else in Health is never read.
struct Metric: Sendable {
    let name: String
    let title: String
    let identifier: HKQuantityTypeIdentifier
    let unit: HKUnit
    let unitLabel: String
    var scale: Double = 1
    /// Additive over time (steps, minutes). Sent as hourly totals so that Apple Health
    /// removes the double counting between iPhone and Apple Watch.
    var summed = false

    var type: HKQuantityType { HKQuantityType(identifier) }

    static let all: [Metric] = [
        Metric(name: "steps", title: "steps", identifier: .stepCount, unit: .count(), unitLabel: "count", summed: true),
        Metric(name: "exercise_min", title: "exercise minutes", identifier: .appleExerciseTime, unit: .minute(), unitLabel: "min", summed: true),
        Metric(name: "resting_hr", title: "resting heart rate", identifier: .restingHeartRate, unit: HKUnit.count().unitDivided(by: .minute()), unitLabel: "bpm"),
        Metric(name: "hrv", title: "heart rate variability", identifier: .heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), unitLabel: "ms"),
        Metric(
            name: "vo2max", title: "VO2 max", identifier: .vo2Max,
            unit: HKUnit.literUnit(with: .milli).unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .minute())),
            unitLabel: "ml/kg/min"
        ),
        Metric(name: "weight", title: "weight", identifier: .bodyMass, unit: .gramUnit(with: .kilo), unitLabel: "kg"),
        Metric(name: "body_fat", title: "body fat", identifier: .bodyFatPercentage, unit: .percent(), unitLabel: "%", scale: 100),
        Metric(name: "waist", title: "waist", identifier: .waistCircumference, unit: .meterUnit(with: .centi), unitLabel: "cm"),
    ]
}

/// Formats dates with the UTC offset that applied where the sample was recorded, so the
/// server can assign it to the right local day. Owned by the reader; not shared between threads.
final class Stamp {
    private var formatters: [String: DateFormatter] = [:]

    func string(_ date: Date, in zone: TimeZone = .current) -> String {
        if let formatter = formatters[zone.identifier] { return formatter.string(from: date) }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = zone
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ssXXXXX"
        formatters[zone.identifier] = formatter
        return formatter.string(from: date)
    }
}

/// Reads from Apple Health. This type never writes to Health and never talks to the network.
actor HealthReader {
    static let pageSize = 5000

    private let store = HKHealthStore()
    private let stamp = Stamp()
    private var observing = false

    private let sleepType = HKCategoryType(.sleepAnalysis)
    private let workoutType = HKObjectType.workoutType()

    nonisolated var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    private var sampleTypes: [HKSampleType] {
        Metric.all.map { $0.type as HKSampleType } + [sleepType, workoutType]
    }

    func authorize() async throws {
        guard isAvailable else { throw VitalsError.message("Apple Health is not available on this device.") }
        try await store.requestAuthorization(toShare: [], read: Set(sampleTypes.map { $0 as HKObjectType }))
    }

    /// Asks iOS to wake the app when new data is saved to Health, at most about once an hour.
    func observe(_ changed: @escaping @Sendable () async -> Void) {
        guard isAvailable, !observing else { return }
        observing = true
        for type in sampleTypes {
            let query = HKObserverQuery(sampleType: type, predicate: nil) { _, done, error in
                guard error == nil else {
                    done()
                    return
                }
                Task {
                    await changed()
                    done()
                }
            }
            store.execute(query)
            store.enableBackgroundDelivery(for: type, frequency: .hourly) { _, _ in }
        }
    }

    // MARK: Hourly totals

    /// Hourly totals between two moments, with overlapping sources already merged by Health.
    func hourlyTotals(_ metric: Metric, from: Date, to: Date) async throws -> [Reading] {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
        // Buckets are aligned to UTC hours so that the same hour always produces the same
        // record on the server, whatever time zone the phone is in when it syncs.
        let first = utc.startOfDay(for: from)
        let unit = metric.unit
        let rows: [(Date, Date, Double)] = try await withCheckedThrowingContinuation { continuation in
            let query = HKStatisticsCollectionQuery(
                quantityType: metric.type,
                quantitySamplePredicate: HKQuery.predicateForSamples(withStart: first, end: to, options: []),
                options: .cumulativeSum,
                anchorDate: first,
                intervalComponents: DateComponents(hour: 1)
            )
            query.initialResultsHandler = { _, collection, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                let found = (collection?.statistics() ?? []).compactMap { hour -> (Date, Date, Double)? in
                    guard let total = hour.sumQuantity()?.doubleValue(for: unit), total > 0 else { return nil }
                    return (hour.startDate, hour.endDate, total)
                }
                continuation.resume(returning: found)
            }
            store.execute(query)
        }
        return rows.map { start, end, total in
            Reading(metric: metric.name, start: stamp.string(start), end: stamp.string(end), value: total, unit: metric.unitLabel, source: "Apple Health")
        }
    }

    // MARK: Individual samples

    struct Page: Sendable {
        var batch = Batch()
        var anchor: HKQueryAnchor?
        /// False once Health has nothing newer than the anchor.
        var hasMore = false
    }

    func readings(_ metric: Metric, after anchor: HKQueryAnchor?, since: Date) async throws -> Page {
        let (samples, next, more) = try await changes(of: metric.type, after: anchor, since: since)
        var page = Page(anchor: next, hasMore: more)
        for case let sample as HKQuantitySample in samples {
            let zone = HealthReader.zone(of: sample)
            page.batch.samples.append(Reading(
                metric: metric.name,
                start: stamp.string(sample.startDate, in: zone),
                end: stamp.string(sample.endDate, in: zone),
                value: sample.quantity.doubleValue(for: metric.unit) * metric.scale,
                unit: metric.unitLabel,
                source: HealthReader.source(of: sample)
            ))
        }
        return page
    }

    func sleep(after anchor: HKQueryAnchor?, since: Date) async throws -> Page {
        let (samples, next, more) = try await changes(of: sleepType, after: anchor, since: since)
        var page = Page(anchor: next, hasMore: more)
        for case let sample as HKCategorySample in samples {
            let zone = HealthReader.zone(of: sample)
            // The raw value is the sleep stage: 0 in bed, 1 asleep, 2 awake, 3 core, 4 deep, 5 REM.
            page.batch.samples.append(Reading(
                metric: "sleep",
                start: stamp.string(sample.startDate, in: zone),
                end: stamp.string(sample.endDate, in: zone),
                value: Double(sample.value),
                unit: nil,
                source: HealthReader.source(of: sample)
            ))
        }
        return page
    }

    func workouts(after anchor: HKQueryAnchor?, since: Date) async throws -> Page {
        let (samples, next, more) = try await changes(of: workoutType, after: anchor, since: since)
        var page = Page(anchor: next, hasMore: more)
        for case let workout as HKWorkout in samples {
            let zone = HealthReader.zone(of: workout)
            page.batch.workouts.append(Session(
                type: HealthReader.name(of: workout.workoutActivityType),
                start: stamp.string(workout.startDate, in: zone),
                end: stamp.string(workout.endDate, in: zone),
                minutes: workout.duration / 60,
                source: HealthReader.source(of: workout)
            ))
        }
        return page
    }

    /// Everything added to Health since the anchor, one page at a time.
    private func changes(of type: HKSampleType, after anchor: HKQueryAnchor?, since: Date) async throws -> ([HKSample], HKQueryAnchor?, Bool) {
        try await withCheckedThrowingContinuation { continuation in
            let query = HKAnchoredObjectQuery(
                type: type,
                predicate: HKQuery.predicateForSamples(withStart: since, end: nil, options: []),
                anchor: anchor,
                limit: HealthReader.pageSize
            ) { _, samples, deleted, next, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                let added = samples ?? []
                let more = next != nil && (!added.isEmpty || !(deleted ?? []).isEmpty)
                continuation.resume(returning: (added, next, more))
            }
            store.execute(query)
        }
    }

    // MARK: Details of a sample

    private static func zone(of sample: HKSample) -> TimeZone {
        if let identifier = sample.metadata?[HKMetadataKeyTimeZone] as? String, let zone = TimeZone(identifier: identifier) {
            return zone
        }
        return .current
    }

    /// The server prefers Apple Watch readings when the same moment was measured twice.
    private static func source(of sample: HKSample) -> String {
        let name = sample.sourceRevision.source.name
        let fromWatch = sample.sourceRevision.productType?.hasPrefix("Watch") ?? false
        return fromWatch && !name.localizedCaseInsensitiveContains("watch") ? "\(name) (Watch)" : name
    }

    private static func name(of activity: HKWorkoutActivityType) -> String {
        switch activity {
        case .traditionalStrengthTraining: return "TraditionalStrengthTraining"
        case .functionalStrengthTraining: return "FunctionalStrengthTraining"
        case .coreTraining: return "CoreTraining"
        case .crossTraining: return "CrossTraining"
        case .highIntensityIntervalTraining: return "HighIntensityIntervalTraining"
        case .mixedCardio: return "MixedCardio"
        case .running: return "Running"
        case .walking: return "Walking"
        case .hiking: return "Hiking"
        case .cycling: return "Cycling"
        case .swimming: return "Swimming"
        case .rowing: return "Rowing"
        case .elliptical: return "Elliptical"
        case .stairClimbing: return "StairClimbing"
        case .yoga: return "Yoga"
        case .pilates: return "Pilates"
        case .flexibility: return "Flexibility"
        case .climbing: return "Climbing"
        case .soccer: return "Soccer"
        case .tennis: return "Tennis"
        case .golf: return "Golf"
        default: return "Other"
        }
    }
}
