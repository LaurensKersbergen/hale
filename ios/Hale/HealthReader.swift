import Foundation
import HealthKit

// The JSON the server's /ingest endpoint accepts (docs/data-model.md, "What a source can send").
// Optional fields that are nil are left out of the JSON.

/// What measured a reading, as far as Apple Health knows.
struct Device: Encodable, Sendable {
    var type: String?
    var model: String?
    var manufacturer: String?
    var software: String?
}

struct Reading: Encodable, Sendable {
    /// A code of the server's own (sleep, mindful_min) ...
    var metric: String?
    /// ... or the HealthKit identifier, which the server maps to its code.
    var type: String?
    let start: String
    let end: String
    let value: Double
    var unit: String?
    /// The sample's UUID in Apple Health. Absent on hourly totals, which are not one sample.
    var id: String?
    let source: String
    var app: String?
    var device: Device?
}

struct Session: Encodable, Sendable {
    let type: String
    let start: String
    let end: String
    let minutes: Double
    let source: String
    var id: String?
    var energy_kcal: Double?
    var distance_m: Double?
    var avg_hr: Double?
    var max_hr: Double?
    var app: String?
    var device: Device?
}

/// A value in the details of an event: a number, a word or yes/no.
enum Detail: Encodable, Sendable, Equatable {
    case number(Double)
    case text(String)
    case flag(Bool)

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .number(let value): try container.encode(value)
        case .text(let value): try container.encode(value)
        case .flag(let value): try container.encode(value)
        }
    }
}

/// Something that is more than one number: a meal with its nutrients, an entry in the cycle
/// log. The server keeps it as an event of its category (docs/data-model.md).
struct LoggedEvent: Encodable, Sendable {
    let category: String
    /// What kind of entry within the category, such as "menstrual_flow".
    let type: String
    let start: String
    let end: String
    /// The UUID in Apple Health, so that removing the entry there removes it on the server.
    var id: String?
    let source: String
    var app: String?
    var device: Device?
    var details: [String: Detail] = [:]
}

struct Batch: Encodable, Sendable {
    var samples: [Reading] = []
    var workouts: [Session] = []
    var events: [LoggedEvent] = []
    /// UUIDs of samples that were removed from Apple Health.
    var deleted: [String] = []

    var count: Int { samples.count + workouts.count + events.count + deleted.count }

    mutating func append(_ other: Batch) {
        samples += other.samples
        workouts += other.workouts
        events += other.events
        deleted += other.deleted
    }

    /// Takes at most `limit` records off the front, so that one request stays small.
    mutating func take(_ limit: Int) -> Batch {
        var part = Batch()
        part.samples = Array(samples.prefix(limit))
        samples.removeFirst(part.samples.count)
        part.workouts = Array(workouts.prefix(limit - part.count))
        workouts.removeFirst(part.workouts.count)
        part.events = Array(events.prefix(limit - part.count))
        events.removeFirst(part.events.count)
        part.deleted = Array(deleted.prefix(limit - part.count))
        deleted.removeFirst(part.deleted.count)
        return part
    }
}

/// One Apple Health quantity: what to read, in which unit, and what to call that unit.
/// The units are the ones in the server's src/registry.js; percentages go out on a 0-100 scale.
struct Metric: Sendable {
    let identifier: HKQuantityTypeIdentifier
    let unit: HKUnit
    let unitLabel: String
    var scale: Double = 1
    /// Additive over time (steps, energy, distance). Sent as hourly totals so that Apple Health
    /// removes the double counting between iPhone and Apple Watch.
    var summed = false

    var type: HKQuantityType { HKQuantityType(identifier) }

    private static func raw(_ identifier: HKQuantityTypeIdentifier, _ unit: HKUnit, _ label: String, scale: Double = 1) -> Metric {
        Metric(identifier: identifier, unit: unit, unitLabel: label, scale: scale)
    }

    private static func sum(_ identifier: HKQuantityTypeIdentifier, _ unit: HKUnit, _ label: String) -> Metric {
        Metric(identifier: identifier, unit: unit, unitLabel: label, summed: true)
    }

    private static func percent(_ identifier: HKQuantityTypeIdentifier) -> Metric {
        // Apple Health keeps a percentage as a fraction between 0 and 1.
        Metric(identifier: identifier, unit: HKUnit.percent(), unitLabel: "%", scale: 100)
    }

    static let count: HKUnit = HKUnit.count()
    static let perMinute: HKUnit = HKUnit.count().unitDivided(by: HKUnit.minute())
    static let minutes: HKUnit = HKUnit.minute()
    static let milliseconds: HKUnit = HKUnit.secondUnit(with: .milli)
    static let kcal: HKUnit = HKUnit.kilocalorie()
    static let meters: HKUnit = HKUnit.meter()
    static let centimeters: HKUnit = HKUnit.meterUnit(with: .centi)
    static let metersPerSecond: HKUnit = HKUnit.meter().unitDivided(by: HKUnit.second())
    static let kilograms: HKUnit = HKUnit.gramUnit(with: .kilo)
    static let grams: HKUnit = HKUnit.gram()
    static let milligrams: HKUnit = HKUnit.gramUnit(with: .milli)
    static let micrograms: HKUnit = HKUnit.gramUnit(with: .micro)
    static let liters: HKUnit = HKUnit.liter()
    static let milliliters: HKUnit = HKUnit.literUnit(with: .milli)
    static let celsius: HKUnit = HKUnit.degreeCelsius()
    static let mmHg: HKUnit = HKUnit.millimeterOfMercury()
    static let watts: HKUnit = HKUnit.watt()
    static let decibels: HKUnit = HKUnit.decibelAWeightedSoundPressureLevel()

    /// The eight quantities the briefing is built on. They are sent first.
    static let pillars: [Metric] = [
        sum(.stepCount, count, "count"),
        sum(.appleExerciseTime, minutes, "min"),
        raw(.restingHeartRate, perMinute, "bpm"),
        raw(.heartRateVariabilitySDNN, milliseconds, "ms"),
        raw(.vo2Max, HKUnit.literUnit(with: .milli).unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: HKUnit.minute())), "ml/kg/min"),
        raw(.bodyMass, kilograms, "kg"),
        percent(.bodyFatPercentage),
        raw(.waistCircumference, centimeters, "cm"),
    ]

    private static let heartAndBlood: [Metric] = [
        raw(.heartRate, perMinute, "bpm"),
        raw(.walkingHeartRateAverage, perMinute, "bpm"),
        raw(.heartRateRecoveryOneMinute, perMinute, "bpm"),
        raw(.bloodPressureSystolic, mmHg, "mmHg"),
        raw(.bloodPressureDiastolic, mmHg, "mmHg"),
        percent(.atrialFibrillationBurden),
        percent(.peripheralPerfusionIndex),
        percent(.oxygenSaturation),
        raw(.respiratoryRate, perMinute, "/min"),
        raw(.bloodGlucose, HKUnit.moleUnit(with: .milli, molarMass: HKUnitMolarMassBloodGlucose).unitDivided(by: HKUnit.liter()), "mmol/L"),
        percent(.bloodAlcoholContent),
        raw(.forcedVitalCapacity, liters, "l"),
        raw(.forcedExpiratoryVolume1, liters, "l"),
        raw(.peakExpiratoryFlowRate, HKUnit.liter().unitDivided(by: HKUnit.minute()), "l/min"),
        raw(.electrodermalActivity, HKUnit.siemenUnit(with: .micro), "uS"),
        // Entered by hand or by one app, so there is nothing to merge: each entry is sent as it is,
        // and removing one in Health removes it on the server.
        raw(.inhalerUsage, count, "count"),
        raw(.insulinDelivery, HKUnit.internationalUnit(), "IU"),
        raw(.numberOfTimesFallen, count, "count"),
    ]

    private static let body: [Metric] = [
        raw(.height, centimeters, "cm"),
        raw(.bodyMassIndex, count, "kg/m2"),
        raw(.leanBodyMass, kilograms, "kg"),
        raw(.bodyTemperature, celsius, "degC"),
        raw(.basalBodyTemperature, celsius, "degC"),
        raw(.appleSleepingWristTemperature, celsius, "degC"),
    ]

    private static let activity: [Metric] = [
        sum(.activeEnergyBurned, kcal, "kcal"),
        sum(.basalEnergyBurned, kcal, "kcal"),
        sum(.appleStandTime, minutes, "min"),
        sum(.appleMoveTime, minutes, "min"),
        sum(.flightsClimbed, count, "count"),
        sum(.distanceWalkingRunning, meters, "m"),
        sum(.distanceCycling, meters, "m"),
        sum(.distanceSwimming, meters, "m"),
        sum(.distanceWheelchair, meters, "m"),
        sum(.distanceDownhillSnowSports, meters, "m"),
        sum(.swimmingStrokeCount, count, "count"),
        sum(.pushCount, count, "count"),
        sum(.timeInDaylight, minutes, "min"),
        raw(.physicalEffort, HKUnit.kilocalorie().unitDivided(by: HKUnit.hour().unitMultiplied(by: HKUnit.gramUnit(with: .kilo))), "kcal/hr/kg"),
        raw(.nikeFuel, count, "count"),
        raw(.underwaterDepth, meters, "m"),
        raw(.waterTemperature, celsius, "degC"),
    ]

    private static let movement: [Metric] = [
        raw(.walkingSpeed, metersPerSecond, "m/s"),
        raw(.walkingStepLength, centimeters, "cm"),
        percent(.walkingAsymmetryPercentage),
        percent(.walkingDoubleSupportPercentage),
        percent(.appleWalkingSteadiness),
        raw(.stairAscentSpeed, metersPerSecond, "m/s"),
        raw(.stairDescentSpeed, metersPerSecond, "m/s"),
        raw(.sixMinuteWalkTestDistance, meters, "m"),
        raw(.runningSpeed, metersPerSecond, "m/s"),
        raw(.runningPower, watts, "W"),
        raw(.runningStrideLength, meters, "m"),
        raw(.runningVerticalOscillation, centimeters, "cm"),
        raw(.runningGroundContactTime, milliseconds, "ms"),
        raw(.cyclingPower, watts, "W"),
        raw(.cyclingCadence, perMinute, "rpm"),
        raw(.cyclingSpeed, metersPerSecond, "m/s"),
        raw(.cyclingFunctionalThresholdPower, watts, "W"),
        raw(.environmentalAudioExposure, decibels, "dB"),
        raw(.headphoneAudioExposure, decibels, "dB"),
        raw(.environmentalSoundReduction, decibels, "dB"),
        raw(.uvExposure, count, "index"),
    ]

    // Food and drink are logged by hand or by one app: sent entry by entry, like the other
    // hand-entered kinds above.
    private static let nutrition: [Metric] = [
        raw(.dietaryEnergyConsumed, kcal, "kcal"),
        raw(.dietaryProtein, grams, "g"),
        raw(.dietaryCarbohydrates, grams, "g"),
        raw(.dietaryFatTotal, grams, "g"),
        raw(.dietaryFiber, grams, "g"),
        raw(.dietarySugar, grams, "g"),
        raw(.dietarySodium, milligrams, "mg"),
        raw(.dietaryCaffeine, milligrams, "mg"),
        raw(.dietaryWater, milliliters, "ml"),
        raw(.numberOfAlcoholicBeverages, count, "count"),
        raw(.dietaryFatSaturated, grams, "g"),
        raw(.dietaryFatMonounsaturated, grams, "g"),
        raw(.dietaryFatPolyunsaturated, grams, "g"),
        raw(.dietaryCholesterol, milligrams, "mg"),
        raw(.dietaryPotassium, milligrams, "mg"),
        raw(.dietaryChloride, milligrams, "mg"),
        raw(.dietaryCalcium, milligrams, "mg"),
        raw(.dietaryIron, milligrams, "mg"),
        raw(.dietaryMagnesium, milligrams, "mg"),
        raw(.dietaryPhosphorus, milligrams, "mg"),
        raw(.dietaryZinc, milligrams, "mg"),
        raw(.dietaryCopper, milligrams, "mg"),
        raw(.dietaryManganese, milligrams, "mg"),
    ]

    private static let vitamins: [Metric] = [
        raw(.dietaryVitaminC, milligrams, "mg"),
        raw(.dietaryVitaminE, milligrams, "mg"),
        raw(.dietaryVitaminB6, milligrams, "mg"),
        raw(.dietaryThiamin, milligrams, "mg"),
        raw(.dietaryRiboflavin, milligrams, "mg"),
        raw(.dietaryNiacin, milligrams, "mg"),
        raw(.dietaryPantothenicAcid, milligrams, "mg"),
        raw(.dietaryVitaminA, micrograms, "mcg"),
        raw(.dietaryVitaminB12, micrograms, "mcg"),
        raw(.dietaryVitaminD, micrograms, "mcg"),
        raw(.dietaryVitaminK, micrograms, "mcg"),
        raw(.dietaryFolate, micrograms, "mcg"),
        raw(.dietaryBiotin, micrograms, "mcg"),
        raw(.dietarySelenium, micrograms, "mcg"),
        raw(.dietaryChromium, micrograms, "mcg"),
        raw(.dietaryMolybdenum, micrograms, "mcg"),
        raw(.dietaryIodine, micrograms, "mcg"),
    ]

    /// Kinds that only newer versions of iOS know. The app runs on iOS 17, and is also built
    /// with Xcode 16.4, whose SDK ends at iOS 18.
    private static var newer: [Metric] {
        var list: [Metric] = []
        if #available(iOS 18.0, *) {
            list += [
                sum(.distanceCrossCountrySkiing, meters, "m"),
                sum(.distancePaddleSports, meters, "m"),
                sum(.distanceRowing, meters, "m"),
                sum(.distanceSkatingSports, meters, "m"),
                raw(.crossCountrySkiingSpeed, metersPerSecond, "m/s"),
                raw(.paddleSportsSpeed, metersPerSecond, "m/s"),
                raw(.rowingSpeed, metersPerSecond, "m/s"),
                raw(.workoutEffortScore, HKUnit.appleEffortScore(), "score"),
                raw(.estimatedWorkoutEffortScore, HKUnit.appleEffortScore(), "score"),
                raw(.appleSleepingBreathingDisturbances, count, "count"),
            ]
        }
        // RMSSD exists from the iOS 27 SDK on, so an older Xcode must not see the name at all.
        #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
            list.append(raw(.heartRateVariabilityRMSSD, milliseconds, "ms"))
        }
        #endif
        return list
    }

    static let all: [Metric] = [pillars, heartAndBlood, body, activity, movement, nutrition, vitamins, newer].flatMap { $0 }

    /// By HealthKit identifier, to find the unit of a nutrient inside a meal.
    static let byIdentifier: [String: Metric] = Dictionary(all.map { ($0.identifier.rawValue, $0) }, uniquingKeysWith: { first, _ in first })
}

/// "DietaryFatTotal" becomes "dietary_fat_total": the form the server uses for names.
func snakeCase(_ name: String) -> String {
    var out = ""
    var previous: Character = "_"
    for letter in name {
        if letter.isUppercase, previous.isLowercase { out.append("_") }
        out.append(contentsOf: letter.lowercased())
        previous = letter
    }
    return out
}

/// The entries of the cycle log: menstrual flow and the kinds Apple Health files with it.
/// Sexual activity is filed there too and is left out: it says nothing about the cycle.
enum Cycle {
    static let kinds: [HKCategoryTypeIdentifier] = [
        .menstrualFlow, .intermenstrualBleeding, .ovulationTestResult, .cervicalMucusQuality,
        .contraceptive, .pregnancy, .lactation, .pregnancyTestResult, .progesteroneTestResult,
        .infrequentMenstrualCycles, .irregularMenstrualCycles, .persistentIntermenstrualBleeding, .prolongedMenstrualPeriods,
    ]

    static let prefix = "HKCategoryTypeIdentifier"

    /// What the number Apple Health stores for an entry means. The number itself is sent as
    /// well, so a value this list does not know is not lost. Kinds that are only a fact
    /// (pregnancy, bleeding between periods) have no values to name.
    private static let labels: [String: [Int: String]] = [
        HKCategoryTypeIdentifier.menstrualFlow.rawValue: [1: "unspecified", 2: "light", 3: "medium", 4: "heavy", 5: "none"],
        HKCategoryTypeIdentifier.ovulationTestResult.rawValue: [1: "negative", 2: "lh_surge", 3: "indeterminate", 4: "estrogen_surge"],
        HKCategoryTypeIdentifier.cervicalMucusQuality.rawValue: [1: "dry", 2: "sticky", 3: "creamy", 4: "watery", 5: "egg_white"],
        HKCategoryTypeIdentifier.contraceptive.rawValue: [1: "unspecified", 2: "implant", 3: "injection", 4: "intrauterine_device", 5: "intravaginal_ring", 6: "oral", 7: "patch"],
        HKCategoryTypeIdentifier.pregnancyTestResult.rawValue: [1: "negative", 2: "positive", 3: "indeterminate"],
        HKCategoryTypeIdentifier.progesteroneTestResult.rawValue: [1: "negative", 2: "positive", 3: "indeterminate"],
    ]

    static func label(_ kind: HKCategoryTypeIdentifier, _ value: Int) -> String? { labels[kind.rawValue]?[value] }

    static func name(_ kind: HKCategoryTypeIdentifier) -> String {
        snakeCase(kind.rawValue.hasPrefix(prefix) ? String(kind.rawValue.dropFirst(prefix.count)) : kind.rawValue)
    }
}

/// One stream of data from Apple Health, with its own progress on this phone.
enum Feed: Sendable {
    /// An additive quantity, sent as hourly totals merged by Apple Health.
    case totals(Metric)
    /// Any other quantity, sent sample by sample.
    case samples(Metric)
    case sleep
    case mindful
    case workouts
    /// Food entries that Health groups: one meal with the nutrients it holds.
    case meals
    /// One kind of entry in the cycle log.
    case cycle(HKCategoryTypeIdentifier)

    /// The pillars come first so that a new server can show a briefing as soon as possible.
    static let all: [Feed] = {
        var feeds: [Feed] = Metric.all.map { $0.summed ? Feed.totals($0) : Feed.samples($0) }
        feeds.insert(contentsOf: [Feed.sleep, Feed.workouts], at: Metric.pillars.count)
        feeds.append(Feed.mindful)
        feeds.append(Feed.meals)
        feeds += Cycle.kinds.map { Feed.cycle($0) }
        return feeds
    }()

    /// Under this name the progress of the feed is remembered.
    var name: String {
        switch self {
        case .totals(let metric), .samples(let metric): return metric.identifier.rawValue
        case .sleep: return "sleep"
        case .mindful: return "mindful"
        case .workouts: return "workouts"
        case .meals: return "meals"
        case .cycle(let kind): return kind.rawValue
        }
    }

    var sampleType: HKSampleType {
        switch self {
        case .totals(let metric), .samples(let metric): return metric.type
        case .sleep: return HKCategoryType(.sleepAnalysis)
        case .mindful: return HKCategoryType(.mindfulSession)
        case .workouts: return HKObjectType.workoutType()
        case .meals: return HKCorrelationType(.food)
        case .cycle(let kind): return HKCategoryType(kind)
        }
    }

    /// What to ask read access for. Health refuses a request for a correlation type: a meal
    /// can be read once the nutrients inside it can, and those are asked for as quantities.
    var readType: HKObjectType? {
        if case .meals = self { return nil }
        return sampleType
    }

    /// Whether Health is asked to wake the app for this feed. A meal has no access of its own
    /// to deliver on; logging one saves its nutrients too, and those wake the app.
    var isObserved: Bool { readType != nil }
}

/// Formats dates with the UTC offset that applied where the sample was recorded, so the
/// server can assign it to the right local day: "2026-11-27T07:12:33+01:00".
/// Written out by hand: a DateFormatter takes about 7 microseconds per date, two dates per
/// sample, which made it the slowest step between Apple Health and the network.
enum Stamp {
    static func string(_ date: Date, in zone: TimeZone = .current) -> String {
        let offset = zone.secondsFromGMT(for: date)
        // Whole seconds, rounded down, also before 1970.
        let local = Int(date.timeIntervalSince1970.rounded(.down)) + offset
        let second = ((local % 86400) + 86400) % 86400
        let (year, month, day) = civil((local - second) / 86400)

        var out: [UInt8] = []
        out.reserveCapacity(28)
        func two(_ n: Int) { out.append(UInt8(48 + n / 10 % 10)); out.append(UInt8(48 + n % 10)) }
        func add(_ character: Unicode.Scalar) { out.append(UInt8(ascii: character)) }
        two(year / 100); two(year % 100); add("-"); two(month); add("-"); two(day); add("T")
        two(second / 3600); add(":"); two(second / 60 % 60); add(":"); two(second % 60)
        if offset == 0 {
            add("Z")
        } else {
            let size = abs(offset)
            add(offset < 0 ? "-" : "+"); two(size / 3600); add(":"); two(size / 60 % 60)
            // Only offsets from before time zones were standardised have seconds.
            if size % 60 != 0 { add(":"); two(size % 60) }
        }
        return String(decoding: out, as: UTF8.self)
    }

    /// Year, month and day in the Gregorian calendar from the number of days since 1970-01-01.
    /// Counted in eras of 400 years that start on 1 March, so that a leap day comes last.
    private static func civil(_ days: Int) -> (Int, Int, Int) {
        let z = days + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let dayOfEra = z - era * 146_097
        let yearOfEra = (dayOfEra - dayOfEra / 1460 + dayOfEra / 36_524 - dayOfEra / 146_096) / 365
        let dayOfYear = dayOfEra - (365 * yearOfEra + yearOfEra / 4 - yearOfEra / 100)
        let shifted = (5 * dayOfYear + 2) / 153
        let month = shifted < 10 ? shifted + 3 : shifted - 9
        return (yearOfEra + era * 400 + (month <= 2 ? 1 : 0), month, dayOfYear - (153 * shifted + 2) / 5 + 1)
    }
}

/// Tells the first call of an observer from the later ones. Health calls from its own threads.
private final class FirstCall: @unchecked Sendable {
    private let lock = NSLock()
    private var taken = false

    /// True the first time, false ever after.
    func take() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if taken { return false }
        taken = true
        return true
    }
}

/// Reads from Apple Health. This type never writes to Health and never talks to the network.
/// Not an actor: Health answers several queries at once, and turning thousands of samples into
/// records takes as long as reading them, so reads that run side by side must not wait for each
/// other. The store is safe to use from any thread; the one thing kept is behind a lock.
final class HealthReader: @unchecked Sendable {
    private let store = HKHealthStore()
    private let lock = NSLock()
    private var observing = false

    var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    func authorize() async throws {
        guard isAvailable else { throw HaleError.message("Apple Health is not available on this device. Use Olna on an iPhone with the Health app.") }
        try await store.requestAuthorization(toShare: [], read: Set(Feed.all.compactMap { $0.readType }))
    }

    /// Asks iOS to wake the app when new data is saved to Health. iOS decides how often: at
    /// once for most kinds, about hourly for the ones that change all day, like steps.
    func observe(_ changed: @escaping @Sendable () async -> Void) {
        guard isAvailable else { return }
        let first = lock.withLock { () -> Bool in
            defer { observing = true }
            return !observing
        }
        guard first else { return }
        for feed in Feed.all where feed.isObserved {
            let type = feed.sampleType
            let first = FirstCall()
            let query = HKObserverQuery(sampleType: type, predicate: nil) { _, done, error in
                // Health calls every observer once when it is registered, whether or not there
                // is anything new. That happens inside a sync, which reads everything anyway:
                // answering it with another sync sent the last days of totals a second time.
                guard error == nil, !first.take() else {
                    done()
                    return
                }
                Task {
                    await changed()
                    done()
                }
            }
            store.execute(query)
            store.enableBackgroundDelivery(for: type, frequency: .immediate) { _, _ in }
        }
    }

    // MARK: Hourly totals

    /// Midnight UTC on or before a moment. Hourly totals are cut on UTC hours so that the same
    /// hour always produces the same record on the server, whatever time zone the phone is in.
    static func utcDay(_ date: Date) -> Date {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
        return utc.startOfDay(for: date)
    }

    /// Hourly totals between two moments, with overlapping sources already merged by Health.
    func hourlyTotals(_ metric: Metric, from: Date, to: Date) async throws -> [Reading] {
        let first = HealthReader.utcDay(from)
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
                    // A sample that straddles the edge of the period also gives the hour outside
                    // it a share. That hour is incomplete here, and belongs to another request.
                    guard hour.startDate >= first, hour.startDate < to else { return nil }
                    guard let sum = hour.sumQuantity(), sum.is(compatibleWith: unit) else { return nil }
                    let total = sum.doubleValue(for: unit)
                    return total > 0 ? (hour.startDate, hour.endDate, total) : nil
                }
                continuation.resume(returning: found)
            }
            store.execute(query)
        }
        return rows.map { start, end, total in
            Reading(type: metric.identifier.rawValue, start: Stamp.string(start), end: Stamp.string(end), value: total, unit: metric.unitLabel, source: "Apple Health")
        }
    }

    /// Whether Health holds anything of this kind that ended at or before a moment, or with no
    /// options, that started before it.
    func hasSamples(of type: HKSampleType, before date: Date, options: HKQueryOptions = .strictEndDate) async throws -> Bool {
        let found = try await samples(of: type, predicate: HKQuery.predicateForSamples(withStart: nil, end: date, options: options), limit: 1, sort: nil)
        return !found.isEmpty
    }

    /// When the newest sample of a feed ends, nil when Health has none.
    func newestEnd(_ feed: Feed) async throws -> Date? {
        try await samples(of: feed.sampleType, predicate: nil, limit: 1, sort: HealthReader.newestFirst).first?.endDate
    }

    // MARK: Individual samples

    struct Page: Sendable {
        var batch = Batch()
        /// Where the next request for changes starts.
        var anchor: HKQueryAnchor?
        /// Where the next request for older history starts.
        var oldest: Date?
        /// False once Health has nothing more in this direction.
        var hasMore = false
    }

    /// What was added to and removed from Health since the anchor, one page at a time.
    /// With `keep` off the page is only counted: that is how a new feed finds the anchor of
    /// this moment, before its history is sent from the newest sample back.
    func changes(_ feed: Feed, after anchor: HKQueryAnchor?, limit: Int, keep: Bool = true) async throws -> Page {
        let type = feed.sampleType
        let (added, removed, next): ([HKSample], [UUID], HKQueryAnchor?) = try await withCheckedThrowingContinuation { continuation in
            let query = HKAnchoredObjectQuery(type: type, predicate: nil, anchor: anchor, limit: limit) { _, samples, deleted, newAnchor, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                continuation.resume(returning: (samples ?? [], (deleted ?? []).map { $0.uuid }, newAnchor))
            }
            store.execute(query)
        }
        // Removed samples take up room in a page as well. Counting only the added ones would
        // make a full page look like the last one, and everything after it would be skipped.
        var page = Page(anchor: next, hasMore: next != nil && added.count + removed.count >= limit)
        guard keep else { return page }
        for sample in added { add(sample, of: feed, to: &page.batch) }
        page.batch.deleted = removed.map { $0.uuidString }
        return page
    }

    /// An anchor to start looking for the one of this moment from. Health hands anchors out in the
    /// order in which samples were saved, and the anchor it gives with a filter is the one of the
    /// last sample that matched. So the newest sample of the last days is usually close to the
    /// end, and saves passing everything before it. It is never beyond something that was not
    /// seen: with nothing in these days it is the beginning, and all of it is passed after all.
    func recentAnchor(_ feed: Feed) async throws -> HKQueryAnchor? {
        let since = HKQuery.predicateForSamples(withStart: Date().addingTimeInterval(-2 * 86400), end: nil, options: [])
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKAnchoredObjectQuery(type: feed.sampleType, predicate: since, anchor: nil, limit: HKObjectQueryNoLimit) { _, _, _, anchor, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: anchor) }
            }
            store.execute(query)
        }
    }

    /// The newest samples that ended at or before the cursor, or the newest of all without one,
    /// and not before `start` when there is one.
    func history(_ feed: Feed, endingBy cursor: Date?, from start: Date? = nil, limit: Int) async throws -> Page {
        // The millisecond keeps samples that end exactly on the cursor in the next page. They
        // are sent twice, which the server ignores; leaving them out would lose them.
        let predicate = cursor == nil && start == nil ? nil : HKQuery.predicateForSamples(withStart: start, end: cursor?.addingTimeInterval(0.001), options: .strictEndDate)
        let found = try await samples(of: feed.sampleType, predicate: predicate, limit: limit, sort: HealthReader.newestFirst)
        var page = Page(hasMore: found.count >= limit)
        for sample in found { add(sample, of: feed, to: &page.batch) }
        if let last = found.last {
            // A whole page that ends at one instant would never move the cursor: step past it.
            page.oldest = cursor.map { last.endDate < $0 ? last.endDate : $0.addingTimeInterval(-0.001) } ?? last.endDate
        }
        return page
    }

    #if canImport(Darwin)
    private static let newestFirst: [NSSortDescriptor]? = [NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: false)]
    #else
    // Foundation on Linux has no sort descriptors with a key. The stand-in for Health that the
    // checks use always answers newest first.
    private static let newestFirst: [NSSortDescriptor]? = nil
    #endif

    private func samples(of type: HKSampleType, predicate: NSPredicate?, limit: Int, sort: [NSSortDescriptor]?) async throws -> [HKSample] {
        try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(sampleType: type, predicate: predicate, limit: limit, sortDescriptors: sort) { _, samples, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                continuation.resume(returning: samples ?? [])
            }
            store.execute(query)
        }
    }

    // MARK: Details of a sample

    private func add(_ sample: HKSample, of feed: Feed, to batch: inout Batch) {
        let zone = HealthReader.zone(of: sample)
        let start = Stamp.string(sample.startDate, in: zone)
        let end = Stamp.string(sample.endDate, in: zone)
        let id = sample.uuid.uuidString
        let source = HealthReader.source(of: sample)
        let app = sample.sourceRevision.source.bundleIdentifier
        let device = HealthReader.device(of: sample)

        switch (feed, sample) {
        case (.samples(let metric), let reading as HKQuantitySample):
            // Asking a quantity for a unit it cannot be expressed in ends the app.
            guard reading.quantity.is(compatibleWith: metric.unit) else { return }
            batch.samples.append(Reading(
                type: metric.identifier.rawValue, start: start, end: end,
                value: reading.quantity.doubleValue(for: metric.unit) * metric.scale,
                unit: metric.unitLabel, id: id, source: source, app: app, device: device
            ))
        case (.sleep, let stage as HKCategorySample):
            // The raw value is the sleep stage: 0 in bed, 1 asleep, 2 awake, 3 core, 4 deep, 5 REM.
            batch.samples.append(Reading(metric: "sleep", start: start, end: end, value: Double(stage.value), id: id, source: source, app: app, device: device))
        case (.mindful, let session as HKCategorySample):
            batch.samples.append(Reading(
                metric: "mindful_min", start: start, end: end,
                value: session.endDate.timeIntervalSince(session.startDate) / 60,
                unit: "min", id: id, source: source, app: app, device: device
            ))
        case (.workouts, let workout as HKWorkout):
            // Only what Health has already worked out for the workout. Routes are never read.
            func statistics(_ identifier: HKQuantityTypeIdentifier) -> HKStatistics? {
                workout.statistics(for: HKQuantityType(identifier))
            }
            let distances: [HKQuantityTypeIdentifier] = [.distanceWalkingRunning, .distanceCycling, .distanceSwimming, .distanceWheelchair, .distanceDownhillSnowSports]
            let covered = distances.compactMap { statistics($0)?.sumQuantity()?.doubleValue(for: Metric.meters) }
            let heart = statistics(.heartRate)
            batch.workouts.append(Session(
                type: HealthReader.name(of: workout.workoutActivityType),
                start: start, end: end,
                minutes: workout.duration / 60,
                source: source, id: id,
                energy_kcal: statistics(.activeEnergyBurned)?.sumQuantity()?.doubleValue(for: Metric.kcal),
                distance_m: covered.isEmpty ? nil : covered.reduce(0, +),
                avg_hr: heart?.averageQuantity()?.doubleValue(for: Metric.perMinute),
                max_hr: heart?.maximumQuantity()?.doubleValue(for: Metric.perMinute),
                app: app, device: device
            ))
        case (.meals, let meal as HKCorrelation):
            // The nutrients also arrive as readings of their own, which is what day totals are
            // made of. The event says which of them were one meal. The unit is part of the name.
            var nutrients: [String: Double] = [:]
            for case let part as HKQuantitySample in meal.objects {
                let identifier = part.sampleType.identifier
                guard let metric = Metric.byIdentifier[identifier], part.quantity.is(compatibleWith: metric.unit) else { continue }
                let name = snakeCase(String(identifier.dropFirst("HKQuantityTypeIdentifier".count))) + "_" + metric.unitLabel
                nutrients[name, default: 0] += part.quantity.doubleValue(for: metric.unit) * metric.scale
            }
            var details: [String: Detail] = nutrients.mapValues { Detail.number($0) }
            if let food = meal.metadata?[HKMetadataKeyFoodType] as? String { details["food"] = .text(food) }
            batch.events.append(LoggedEvent(category: "meal", type: "food", start: start, end: end, id: id, source: source, app: app, device: device, details: details))
        case (.cycle(let kind), let entry as HKCategorySample):
            var details: [String: Detail] = ["value": .number(Double(entry.value))]
            if let label = Cycle.label(kind, entry.value) { details["label"] = .text(label) }
            if let first = entry.metadata?[HKMetadataKeyMenstrualCycleStart] as? Bool { details["cycle_start"] = .flag(first) }
            batch.events.append(LoggedEvent(category: "menstrual_cycle", type: Cycle.name(kind), start: start, end: end, id: id, source: source, app: app, device: device, details: details))
        default:
            break
        }
    }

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

    /// What measured the sample. The writer says so itself by attaching a device. Without one,
    /// only Apple's own sources are known to run on the hardware in `productType`: for any
    /// other app that is the iPhone the sample passed through, which measured nothing.
    private static func device(of sample: HKSample) -> Device? {
        let revision = sample.sourceRevision
        let fromApple = revision.source.bundleIdentifier.hasPrefix("com.apple.")
        if let attached = sample.device {
            // Apple puts the exact model ("Watch7,5") in productType, and "Watch" in the device.
            let model = fromApple ? (revision.productType ?? attached.model) : attached.model
            return Device(
                type: kind(model ?? attached.name),
                model: model,
                manufacturer: attached.manufacturer,
                software: attached.softwareVersion
            )
        }
        guard fromApple, let product = revision.productType else { return nil }
        let system = revision.operatingSystemVersion
        return Device(
            type: kind(product),
            model: product,
            manufacturer: "Apple Inc.",
            software: "\(system.majorVersion).\(system.minorVersion)" + (system.patchVersion > 0 ? ".\(system.patchVersion)" : "")
        )
    }

    /// The kinds of device this app can tell from a model name. The server works out the rest.
    private static func kind(_ model: String?) -> String? {
        guard let model = model?.lowercased() else { return nil }
        if model.contains("watch") { return "watch" }
        if model.contains("iphone") { return "phone" }
        if model.contains("airpods") { return "headphones" }
        return nil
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
