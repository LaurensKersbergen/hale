// A working stand-in for the parts of HealthKit the app uses. Samples live in memory in
// FakeHealth; queries answer on a background queue, like the real framework.
import Dispatch
import Foundation

public final class FakeHealth: @unchecked Sendable {
    public static let shared = FakeHealth()
    private let lock = NSLock()
    private var samples: [String: [HKSample]] = [:]
    private var observers: [(HKObserverQuery, @Sendable (HKObserverQuery, @escaping HKObserverQueryCompletionHandler, (any Error)?) -> Void)] = []
    private var ranges: [ObjectIdentifier: (Date?, Date?)] = [:]
    private var _served = 0, _authorizations = 0, _backgroundTypes = Set<String>()
    public var locked = false

    public var served: Int { lock.withLock { _served } }
    public var authorizations: Int { lock.withLock { _authorizations } }
    public var backgroundDeliveryTypes: Set<String> { lock.withLock { _backgroundTypes } }
    public var observerCount: Int { lock.withLock { observers.count } }

    public func add(_ sample: HKSample) { lock.withLock { samples[sample.sampleType.identifier, default: []].append(sample) } }

    /// What iOS does when Health receives new data: every observer is told, and the app must call back when done.
    public func deliverInBackground() async {
        let all = lock.withLock { observers }
        await withTaskGroup(of: Void.self) { group in
            for (query, handler) in all {
                group.addTask { await withCheckedContinuation { c in handler(query, { c.resume() }, nil) } }
            }
        }
    }

    func remember(_ predicate: NSPredicate, _ start: Date?, _ end: Date?) { lock.withLock { ranges[ObjectIdentifier(predicate)] = (start, end) } }
    func noteAuthorization() { lock.withLock { _authorizations += 1 } }
    func noteBackground(_ type: HKObjectType) { lock.withLock { _ = _backgroundTypes.insert(type.identifier) } }
    private func inRange(_ sample: HKSample, _ predicate: NSPredicate?) -> Bool {
        guard let predicate, let (start, end) = ranges[ObjectIdentifier(predicate)] else { return true }
        return (start.map { sample.endDate >= $0 } ?? true) && (end.map { sample.startDate <= $0 } ?? true)
    }

    func run(_ query: HKQuery) {
        DispatchQueue.global().async { [self] in
            if locked, !(query is HKObserverQuery) {
                let error = HKError(code: .errorDatabaseInaccessible)
                if let q = query as? HKAnchoredObjectQuery { q.handler(q, nil, nil, nil, error) }
                if let q = query as? HKStatisticsCollectionQuery { q.initialResultsHandler?(q, nil, error) }
                return
            }
            switch query {
            case let q as HKObserverQuery:
                lock.withLock { observers.append((q, q.handler)) }
                q.handler(q, {}, nil)
            case let q as HKAnchoredObjectQuery:
                let (page, next): ([HKSample], Int) = lock.withLock {
                    let all = samples[q.type.identifier] ?? []
                    var index = q.anchor?.position ?? 0
                    var page: [HKSample] = []
                    while index < all.count, page.count < q.limit {
                        if inRange(all[index], q.predicate) { page.append(all[index]) }
                        index += 1
                    }
                    _served += page.count
                    return (page, index)
                }
                q.handler(q, page, [], HKQueryAnchor(position: next), nil)
            case let q as HKStatisticsCollectionQuery:
                let hours: [HKStatistics] = lock.withLock {
                    var buckets: [Int: Double] = [:]
                    for case let s as HKQuantitySample in samples[q.quantityType.identifier] ?? [] where inRange(s, q.predicate) {
                        buckets[Int((s.startDate.timeIntervalSince(q.anchorDate) / 3600).rounded(.down)), default: 0] += s.quantity.value
                    }
                    return buckets.keys.sorted().map { HKStatistics(start: q.anchorDate.addingTimeInterval(Double($0) * 3600), sum: buckets[$0]!) }
                }
                q.initialResultsHandler?(q, HKStatisticsCollection(hours), nil)
            default: break
            }
        }
    }
}

open class HKObjectType: NSObject, @unchecked Sendable {
    public let identifier: String
    init(identifier: String) { self.identifier = identifier }
    public class func workoutType() -> HKWorkoutType { HKWorkoutType(identifier: "HKWorkoutTypeIdentifier") }
    open override func isEqual(_ object: Any?) -> Bool { (object as? HKObjectType)?.identifier == identifier }
    open override var hash: Int { identifier.hashValue }
}
open class HKSampleType: HKObjectType {}
public class HKQuantityType: HKSampleType { public convenience init(_ identifier: HKQuantityTypeIdentifier) { self.init(identifier: identifier.rawValue) } }
public class HKCategoryType: HKSampleType { public convenience init(_ identifier: HKCategoryTypeIdentifier) { self.init(identifier: identifier.rawValue) } }
public class HKWorkoutType: HKSampleType {}

public struct HKQuantityTypeIdentifier: RawRepresentable, Hashable, Sendable {
    public var rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let stepCount = Self(rawValue: "HKQuantityTypeIdentifierStepCount"), appleExerciseTime = Self(rawValue: "HKQuantityTypeIdentifierAppleExerciseTime")
    public static let restingHeartRate = Self(rawValue: "HKQuantityTypeIdentifierRestingHeartRate"), heartRateVariabilitySDNN = Self(rawValue: "HKQuantityTypeIdentifierHeartRateVariabilitySDNN")
    public static let vo2Max = Self(rawValue: "HKQuantityTypeIdentifierVO2Max"), bodyMass = Self(rawValue: "HKQuantityTypeIdentifierBodyMass")
    public static let bodyFatPercentage = Self(rawValue: "HKQuantityTypeIdentifierBodyFatPercentage"), waistCircumference = Self(rawValue: "HKQuantityTypeIdentifierWaistCircumference")
}
public struct HKCategoryTypeIdentifier: RawRepresentable, Hashable, Sendable {
    public var rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let sleepAnalysis = Self(rawValue: "HKCategoryTypeIdentifierSleepAnalysis")
}
public enum HKMetricPrefix: Int, Sendable { case none, femto, pico, nano, micro, milli, centi, deci, deca, hecto, kilo, mega, giga, tera }
/// Units are not converted here: a fake quantity returns the number it was created with,
/// which the tests give in the unit the app asks for.
public class HKUnit: NSObject, @unchecked Sendable {
    public class func count() -> Self { self.init() }
    public class func minute() -> Self { self.init() }
    public class func percent() -> Self { self.init() }
    public class func secondUnit(with prefix: HKMetricPrefix) -> Self { self.init() }
    public class func literUnit(with prefix: HKMetricPrefix) -> Self { self.init() }
    public class func gramUnit(with prefix: HKMetricPrefix) -> Self { self.init() }
    public class func meterUnit(with prefix: HKMetricPrefix) -> Self { self.init() }
    public func unitDivided(by unit: HKUnit) -> HKUnit { self }
    public func unitMultiplied(by unit: HKUnit) -> HKUnit { self }
    public required override init() {}
}
public class HKQuantity: NSObject, @unchecked Sendable {
    let value: Double
    public init(unit: HKUnit, doubleValue: Double) { value = doubleValue }
    public func doubleValue(for unit: HKUnit) -> Double { value }
}
public class HKSource: NSObject, @unchecked Sendable {
    public let name: String
    init(name: String) { self.name = name }
}
public class HKSourceRevision: NSObject, @unchecked Sendable {
    public let source: HKSource
    public let productType: String?
    public init(source name: String, productType: String?) { source = HKSource(name: name); self.productType = productType }
}
open class HKObject: NSObject, @unchecked Sendable {
    public let metadata: [String: Any]?
    public let sourceRevision: HKSourceRevision
    init(metadata: [String: Any]?, source: HKSourceRevision) { self.metadata = metadata; sourceRevision = source }
}
open class HKSample: HKObject {
    public let sampleType: HKSampleType
    public let startDate: Date
    public let endDate: Date
    init(type: HKSampleType, start: Date, end: Date, metadata: [String: Any]?, source: HKSourceRevision) {
        sampleType = type; startDate = start; endDate = end
        super.init(metadata: metadata, source: source)
    }
}
public let iPhoneSource = HKSourceRevision(source: "Sam’s iPhone", productType: "iPhone16,1")
public let watchSource = HKSourceRevision(source: "Sam’s Apple Watch", productType: "Watch7,1")
public class HKQuantitySample: HKSample {
    public let quantity: HKQuantity
    public init(type: HKQuantityType, quantity: HKQuantity, start: Date, end: Date, metadata: [String: Any]? = nil, source: HKSourceRevision = watchSource) {
        self.quantity = quantity
        super.init(type: type, start: start, end: end, metadata: metadata, source: source)
    }
}
public class HKCategorySample: HKSample {
    public let value: Int
    public init(type: HKCategoryType, value: Int, start: Date, end: Date, metadata: [String: Any]? = nil, source: HKSourceRevision = watchSource) {
        self.value = value
        super.init(type: type, start: start, end: end, metadata: metadata, source: source)
    }
}
public class HKWorkout: HKSample {
    public let workoutActivityType: HKWorkoutActivityType
    public var duration: TimeInterval { endDate.timeIntervalSince(startDate) }
    public init(activityType: HKWorkoutActivityType, start: Date, end: Date, metadata: [String: Any]? = nil, source: HKSourceRevision = watchSource) {
        workoutActivityType = activityType
        super.init(type: HKObjectType.workoutType(), start: start, end: end, metadata: metadata, source: source)
    }
}
public enum HKWorkoutActivityType: UInt, Sendable {
    case americanFootball = 1, archery, australianFootball, badminton, baseball, basketball, bowling, boxing, climbing, cricket, crossTraining, curling, cycling, dance, danceInspiredTraining, elliptical, equestrianSports, fencing, fishing, functionalStrengthTraining, golf, gymnastics, handball, hiking, hockey, hunting, lacrosse, martialArts, mindAndBody, mixedMetabolicCardioTraining, paddleSports, play, preparationAndRecovery, racquetball, rowing, rugby, running, sailing, skatingSports, snowSports, soccer, softball, squash, stairClimbing, surfingSports, swimming, tableTennis, tennis, trackAndField, traditionalStrengthTraining, volleyball, walking, waterFitness, waterPolo, waterSports, wrestling, yoga, barre, coreTraining, crossCountrySkiing, downhillSkiing, flexibility, highIntensityIntervalTraining, jumpRope, kickboxing, pilates, snowboarding, stairs, stepTraining, wheelchairWalkPace, wheelchairRunPace, taiChi, mixedCardio, handCycling, discSports, fitnessGaming, cardioDance, socialDance, pickleball, cooldown
    case other = 3000
}
public let HKMetadataKeyTimeZone: String = "HKTimeZone"

public class HKQueryAnchor: NSObject, NSSecureCoding, @unchecked Sendable {
    let position: Int
    init(position: Int) { self.position = position }
    public static var supportsSecureCoding: Bool { true }
    public func encode(with coder: NSCoder) { coder.encode(position, forKey: "position") }
    public required init?(coder: NSCoder) { position = coder.decodeInteger(forKey: "position") }
}
public class HKDeletedObject: NSObject, @unchecked Sendable {}
public struct HKQueryOptions: OptionSet, Sendable {
    public var rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let strictStartDate = Self(rawValue: 1), strictEndDate = Self(rawValue: 2)
}
open class HKQuery: NSObject, @unchecked Sendable {
    public class func predicateForSamples(withStart startDate: Date?, end endDate: Date?, options: HKQueryOptions = []) -> NSPredicate {
        let predicate = NSPredicate(value: true)
        FakeHealth.shared.remember(predicate, startDate, endDate)
        return predicate
    }
}
public typealias HKObserverQueryCompletionHandler = @Sendable () -> Void
public class HKObserverQuery: HKQuery {
    let handler: @Sendable (HKObserverQuery, @escaping HKObserverQueryCompletionHandler, (any Error)?) -> Void
    public init(sampleType: HKSampleType, predicate: NSPredicate?, updateHandler: @escaping @Sendable (HKObserverQuery, @escaping HKObserverQueryCompletionHandler, (any Error)?) -> Void) { handler = updateHandler }
}
public class HKAnchoredObjectQuery: HKQuery {
    let type: HKSampleType, predicate: NSPredicate?, anchor: HKQueryAnchor?, limit: Int
    let handler: @Sendable (HKAnchoredObjectQuery, [HKSample]?, [HKDeletedObject]?, HKQueryAnchor?, (any Error)?) -> Void
    public init(type: HKSampleType, predicate: NSPredicate?, anchor: HKQueryAnchor?, limit: Int, resultsHandler handler: @escaping @Sendable (HKAnchoredObjectQuery, [HKSample]?, [HKDeletedObject]?, HKQueryAnchor?, (any Error)?) -> Void) {
        self.type = type; self.predicate = predicate; self.anchor = anchor; self.limit = limit; self.handler = handler
    }
}
public class HKStatistics: NSObject, @unchecked Sendable {
    public let startDate: Date
    public var endDate: Date { startDate.addingTimeInterval(3600) }
    let sum: Double
    init(start: Date, sum: Double) { startDate = start; self.sum = sum }
    public func sumQuantity() -> HKQuantity? { HKQuantity(unit: .count(), doubleValue: sum) }
}
public class HKStatisticsCollection: NSObject, @unchecked Sendable {
    let all: [HKStatistics]
    init(_ all: [HKStatistics]) { self.all = all }
    public func statistics() -> [HKStatistics] { all }
    public func enumerateStatistics(from startDate: Date, to endDate: Date, with block: @escaping (HKStatistics, UnsafeMutablePointer<ObjCBool>) -> Void) {}
}
public struct HKStatisticsOptions: OptionSet, Sendable {
    public var rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let cumulativeSum = Self(rawValue: 16)
}
public class HKStatisticsCollectionQuery: HKQuery {
    let quantityType: HKQuantityType, predicate: NSPredicate?, anchorDate: Date
    public init(quantityType: HKQuantityType, quantitySamplePredicate: NSPredicate?, options: HKStatisticsOptions = [], anchorDate: Date, intervalComponents: DateComponents) {
        self.quantityType = quantityType; predicate = quantitySamplePredicate; self.anchorDate = anchorDate
        precondition(options == .cumulativeSum && intervalComponents.hour == 1)
    }
    public var initialResultsHandler: (@Sendable (HKStatisticsCollectionQuery, HKStatisticsCollection?, (any Error)?) -> Void)?
}
public enum HKUpdateFrequency: Int, Sendable { case immediate = 1, hourly, daily, weekly }
public class HKHealthStore: NSObject, @unchecked Sendable {
    public class func isHealthDataAvailable() -> Bool { true }
    public func requestAuthorization(toShare typesToShare: Set<HKSampleType>, read typesToRead: Set<HKObjectType>) async throws {
        precondition(typesToShare.isEmpty, "the app must not ask for write access")
        FakeHealth.shared.noteAuthorization()
    }
    public func execute(_ query: HKQuery) { FakeHealth.shared.run(query) }
    public func enableBackgroundDelivery(for type: HKObjectType, frequency: HKUpdateFrequency, withCompletion completion: @escaping @Sendable (Bool, (any Error)?) -> Void) {
        FakeHealth.shared.noteBackground(type)
        completion(true, nil)
    }
}
public struct HKError: Error {
    public enum Code: Int, Sendable { case errorHealthDataUnavailable = 1, errorHealthDataRestricted, errorInvalidArgument, errorAuthorizationDenied, errorAuthorizationNotDetermined, errorDatabaseInaccessible, errorUserCanceled }
    public var code: Code
    public init(code: Code) { self.code = code }
}
