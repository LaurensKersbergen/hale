// A working stand-in for the parts of HealthKit the app uses. Samples live in memory in
// FakeHealth; queries answer on a background queue, like the real framework.
import Dispatch
import Foundation

public let HKObjectQueryNoLimit = 0

public final class FakeHealth: @unchecked Sendable {
    public static let shared = FakeHealth()
    private enum Entry { case added(HKSample), removed(UUID) }
    private let lock = NSLock()
    /// Per type, everything that happened in order: an anchor is a position in this list.
    private var log: [String: [Entry]] = [:]
    private var gone = Set<UUID>()
    private var observers: [(HKObserverQuery, @Sendable (HKObserverQuery, @escaping HKObserverQueryCompletionHandler, (any Error)?) -> Void)] = []
    private var ranges: [ObjectIdentifier: (Date?, Date?, HKQueryOptions)] = [:]
    private var _served = 0, _historyServed = 0, _authorizations = 0, _backgroundTypes = Set<String>()
    public var locked = false

    /// Samples handed out by anchored queries (changes since an anchor).
    public var served: Int { lock.withLock { _served } }
    /// Samples handed out by sample queries (history, newest first).
    public var historyServed: Int { lock.withLock { _historyServed } }
    public var authorizations: Int { lock.withLock { _authorizations } }
    public var backgroundDeliveryTypes: Set<String> { lock.withLock { _backgroundTypes } }
    public var observerCount: Int { lock.withLock { observers.count } }

    public func add(_ sample: HKSample) { lock.withLock { log[sample.sampleType.identifier, default: []].append(.added(sample)) } }

    /// What happens when a person or an app removes a sample from Health.
    public func delete(_ sample: HKSample) {
        lock.withLock {
            gone.insert(sample.uuid)
            log[sample.sampleType.identifier, default: []].append(.removed(sample.uuid))
        }
    }

    /// What iOS does when Health receives new data: every observer is told, and the app must call back when done.
    public func deliverInBackground() async {
        let all = lock.withLock { observers }
        await withTaskGroup(of: Void.self) { group in
            for (query, handler) in all {
                group.addTask { await withCheckedContinuation { c in handler(query, { c.resume() }, nil) } }
            }
        }
    }

    func remember(_ predicate: NSPredicate, _ start: Date?, _ end: Date?, _ options: HKQueryOptions) { lock.withLock { ranges[ObjectIdentifier(predicate)] = (start, end, options) } }
    func noteAuthorization() { lock.withLock { _authorizations += 1 } }
    func noteBackground(_ type: HKObjectType) { lock.withLock { _ = _backgroundTypes.insert(type.identifier) } }
    private func inRange(_ sample: HKSample, _ predicate: NSPredicate?) -> Bool {
        guard let predicate, let (start, end, options) = ranges[ObjectIdentifier(predicate)] else { return true }
        if let start, sample.endDate < start { return false }
        if let end { return options.contains(.strictEndDate) ? sample.endDate <= end : sample.startDate < end }
        return true
    }
    /// The samples of a type that are in Health now and match. Call with the lock held.
    private func present(_ type: String, _ predicate: NSPredicate?) -> [HKSample] {
        (log[type] ?? []).compactMap { entry -> HKSample? in
            if case .added(let sample) = entry, !gone.contains(sample.uuid), inRange(sample, predicate) { return sample }
            return nil
        }
    }

    func run(_ query: HKQuery) {
        DispatchQueue.global().async { [self] in
            if locked, !(query is HKObserverQuery) {
                let error = HKError(code: .errorDatabaseInaccessible)
                if let q = query as? HKAnchoredObjectQuery { q.handler(q, nil, nil, nil, error) }
                if let q = query as? HKSampleQuery { q.handler(q, nil, error) }
                if let q = query as? HKStatisticsCollectionQuery { q.initialResultsHandler?(q, nil, error) }
                return
            }
            switch query {
            case let q as HKObserverQuery:
                lock.withLock { observers.append((q, q.handler)) }
                q.handler(q, {}, nil)
            case let q as HKAnchoredObjectQuery:
                // Like Health, a removed sample takes up room in the page: the limit is on both together.
                let (page, removed, next): ([HKSample], [HKDeletedObject], Int) = lock.withLock {
                    let all = log[q.type.identifier] ?? []
                    var index = q.anchor?.position ?? 0
                    var page: [HKSample] = []
                    var removed: [HKDeletedObject] = []
                    // With a filter the anchor is that of the last sample that matched, as measured
                    // on iOS 27. Without a match it stays where it was.
                    var matched = index
                    let limit = q.limit == HKObjectQueryNoLimit ? Int.max : q.limit
                    while index < all.count, page.count + removed.count < limit {
                        switch all[index] {
                        case .added(let sample):
                            if !gone.contains(sample.uuid), inRange(sample, q.predicate) { page.append(sample); matched = index + 1 }
                        case .removed(let uuid):
                            removed.append(HKDeletedObject(uuid: uuid))
                        }
                        index += 1
                    }
                    if q.predicate != nil { return (page, removed, matched) }
                    _served += page.count
                    return (page, removed, index)
                }
                q.handler(q, page, removed, HKQueryAnchor(position: next), nil)
            case let q as HKSampleQuery:
                // Always newest first by end date: the only order the app asks for.
                let found: [HKSample] = lock.withLock {
                    let page = Array(present(q.type.identifier, q.predicate).sorted { $0.endDate > $1.endDate }.prefix(q.limit))
                    if q.limit > 1 { _historyServed += page.count }
                    return page
                }
                q.handler(q, found, nil)
            case let q as HKStatisticsCollectionQuery:
                let hours: [HKStatistics] = lock.withLock {
                    var buckets: [Int: Double] = [:]
                    for case let s as HKQuantitySample in present(q.quantityType.identifier, q.predicate) {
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
public class HKCorrelationType: HKSampleType { public convenience init(_ identifier: HKCorrelationTypeIdentifier) { self.init(identifier: identifier.rawValue) } }
public struct HKCorrelationTypeIdentifier: RawRepresentable, Hashable, Sendable {
    public var rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let food = Self(rawValue: "HKCorrelationTypeIdentifierFood"), bloodPressure = Self(rawValue: "HKCorrelationTypeIdentifierBloodPressure")
}

public struct HKQuantityTypeIdentifier: RawRepresentable, Hashable, Sendable {
    public var rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let stepCount = Self(rawValue: "HKQuantityTypeIdentifierStepCount"), appleExerciseTime = Self(rawValue: "HKQuantityTypeIdentifierAppleExerciseTime")
    public static let restingHeartRate = Self(rawValue: "HKQuantityTypeIdentifierRestingHeartRate"), heartRateVariabilitySDNN = Self(rawValue: "HKQuantityTypeIdentifierHeartRateVariabilitySDNN")
    public static let vo2Max = Self(rawValue: "HKQuantityTypeIdentifierVO2Max"), bodyMass = Self(rawValue: "HKQuantityTypeIdentifierBodyMass")
    public static let bodyFatPercentage = Self(rawValue: "HKQuantityTypeIdentifierBodyFatPercentage"), waistCircumference = Self(rawValue: "HKQuantityTypeIdentifierWaistCircumference")
    public static let heartRate = Self(rawValue: "HKQuantityTypeIdentifierHeartRate"), walkingHeartRateAverage = Self(rawValue: "HKQuantityTypeIdentifierWalkingHeartRateAverage")
    public static let heartRateRecoveryOneMinute = Self(rawValue: "HKQuantityTypeIdentifierHeartRateRecoveryOneMinute"), bloodPressureSystolic = Self(rawValue: "HKQuantityTypeIdentifierBloodPressureSystolic")
    public static let bloodPressureDiastolic = Self(rawValue: "HKQuantityTypeIdentifierBloodPressureDiastolic"), atrialFibrillationBurden = Self(rawValue: "HKQuantityTypeIdentifierAtrialFibrillationBurden")
    public static let peripheralPerfusionIndex = Self(rawValue: "HKQuantityTypeIdentifierPeripheralPerfusionIndex"), oxygenSaturation = Self(rawValue: "HKQuantityTypeIdentifierOxygenSaturation")
    public static let respiratoryRate = Self(rawValue: "HKQuantityTypeIdentifierRespiratoryRate"), bloodGlucose = Self(rawValue: "HKQuantityTypeIdentifierBloodGlucose")
    public static let bloodAlcoholContent = Self(rawValue: "HKQuantityTypeIdentifierBloodAlcoholContent"), forcedVitalCapacity = Self(rawValue: "HKQuantityTypeIdentifierForcedVitalCapacity")
    public static let forcedExpiratoryVolume1 = Self(rawValue: "HKQuantityTypeIdentifierForcedExpiratoryVolume1"), peakExpiratoryFlowRate = Self(rawValue: "HKQuantityTypeIdentifierPeakExpiratoryFlowRate")
    public static let electrodermalActivity = Self(rawValue: "HKQuantityTypeIdentifierElectrodermalActivity"), inhalerUsage = Self(rawValue: "HKQuantityTypeIdentifierInhalerUsage")
    public static let insulinDelivery = Self(rawValue: "HKQuantityTypeIdentifierInsulinDelivery"), numberOfTimesFallen = Self(rawValue: "HKQuantityTypeIdentifierNumberOfTimesFallen")
    public static let height = Self(rawValue: "HKQuantityTypeIdentifierHeight"), bodyMassIndex = Self(rawValue: "HKQuantityTypeIdentifierBodyMassIndex")
    public static let leanBodyMass = Self(rawValue: "HKQuantityTypeIdentifierLeanBodyMass"), bodyTemperature = Self(rawValue: "HKQuantityTypeIdentifierBodyTemperature")
    public static let basalBodyTemperature = Self(rawValue: "HKQuantityTypeIdentifierBasalBodyTemperature"), appleSleepingWristTemperature = Self(rawValue: "HKQuantityTypeIdentifierAppleSleepingWristTemperature")
    public static let activeEnergyBurned = Self(rawValue: "HKQuantityTypeIdentifierActiveEnergyBurned"), basalEnergyBurned = Self(rawValue: "HKQuantityTypeIdentifierBasalEnergyBurned")
    public static let appleStandTime = Self(rawValue: "HKQuantityTypeIdentifierAppleStandTime"), appleMoveTime = Self(rawValue: "HKQuantityTypeIdentifierAppleMoveTime")
    public static let flightsClimbed = Self(rawValue: "HKQuantityTypeIdentifierFlightsClimbed"), distanceWalkingRunning = Self(rawValue: "HKQuantityTypeIdentifierDistanceWalkingRunning")
    public static let distanceCycling = Self(rawValue: "HKQuantityTypeIdentifierDistanceCycling"), distanceSwimming = Self(rawValue: "HKQuantityTypeIdentifierDistanceSwimming")
    public static let distanceWheelchair = Self(rawValue: "HKQuantityTypeIdentifierDistanceWheelchair"), distanceDownhillSnowSports = Self(rawValue: "HKQuantityTypeIdentifierDistanceDownhillSnowSports")
    public static let swimmingStrokeCount = Self(rawValue: "HKQuantityTypeIdentifierSwimmingStrokeCount"), pushCount = Self(rawValue: "HKQuantityTypeIdentifierPushCount")
    public static let timeInDaylight = Self(rawValue: "HKQuantityTypeIdentifierTimeInDaylight"), physicalEffort = Self(rawValue: "HKQuantityTypeIdentifierPhysicalEffort")
    public static let nikeFuel = Self(rawValue: "HKQuantityTypeIdentifierNikeFuel"), underwaterDepth = Self(rawValue: "HKQuantityTypeIdentifierUnderwaterDepth")
    public static let waterTemperature = Self(rawValue: "HKQuantityTypeIdentifierWaterTemperature"), walkingSpeed = Self(rawValue: "HKQuantityTypeIdentifierWalkingSpeed")
    public static let walkingStepLength = Self(rawValue: "HKQuantityTypeIdentifierWalkingStepLength"), walkingAsymmetryPercentage = Self(rawValue: "HKQuantityTypeIdentifierWalkingAsymmetryPercentage")
    public static let walkingDoubleSupportPercentage = Self(rawValue: "HKQuantityTypeIdentifierWalkingDoubleSupportPercentage"), appleWalkingSteadiness = Self(rawValue: "HKQuantityTypeIdentifierAppleWalkingSteadiness")
    public static let stairAscentSpeed = Self(rawValue: "HKQuantityTypeIdentifierStairAscentSpeed"), stairDescentSpeed = Self(rawValue: "HKQuantityTypeIdentifierStairDescentSpeed")
    public static let sixMinuteWalkTestDistance = Self(rawValue: "HKQuantityTypeIdentifierSixMinuteWalkTestDistance"), runningSpeed = Self(rawValue: "HKQuantityTypeIdentifierRunningSpeed")
    public static let runningPower = Self(rawValue: "HKQuantityTypeIdentifierRunningPower"), runningStrideLength = Self(rawValue: "HKQuantityTypeIdentifierRunningStrideLength")
    public static let runningVerticalOscillation = Self(rawValue: "HKQuantityTypeIdentifierRunningVerticalOscillation"), runningGroundContactTime = Self(rawValue: "HKQuantityTypeIdentifierRunningGroundContactTime")
    public static let cyclingPower = Self(rawValue: "HKQuantityTypeIdentifierCyclingPower"), cyclingCadence = Self(rawValue: "HKQuantityTypeIdentifierCyclingCadence")
    public static let cyclingSpeed = Self(rawValue: "HKQuantityTypeIdentifierCyclingSpeed"), cyclingFunctionalThresholdPower = Self(rawValue: "HKQuantityTypeIdentifierCyclingFunctionalThresholdPower")
    public static let environmentalAudioExposure = Self(rawValue: "HKQuantityTypeIdentifierEnvironmentalAudioExposure"), headphoneAudioExposure = Self(rawValue: "HKQuantityTypeIdentifierHeadphoneAudioExposure")
    public static let environmentalSoundReduction = Self(rawValue: "HKQuantityTypeIdentifierEnvironmentalSoundReduction"), uvExposure = Self(rawValue: "HKQuantityTypeIdentifierUVExposure")
    public static let dietaryEnergyConsumed = Self(rawValue: "HKQuantityTypeIdentifierDietaryEnergyConsumed"), dietaryProtein = Self(rawValue: "HKQuantityTypeIdentifierDietaryProtein")
    public static let dietaryCarbohydrates = Self(rawValue: "HKQuantityTypeIdentifierDietaryCarbohydrates"), dietaryFatTotal = Self(rawValue: "HKQuantityTypeIdentifierDietaryFatTotal")
    public static let dietaryFiber = Self(rawValue: "HKQuantityTypeIdentifierDietaryFiber"), dietarySugar = Self(rawValue: "HKQuantityTypeIdentifierDietarySugar")
    public static let dietarySodium = Self(rawValue: "HKQuantityTypeIdentifierDietarySodium"), dietaryCaffeine = Self(rawValue: "HKQuantityTypeIdentifierDietaryCaffeine")
    public static let dietaryWater = Self(rawValue: "HKQuantityTypeIdentifierDietaryWater"), numberOfAlcoholicBeverages = Self(rawValue: "HKQuantityTypeIdentifierNumberOfAlcoholicBeverages")
    public static let dietaryFatSaturated = Self(rawValue: "HKQuantityTypeIdentifierDietaryFatSaturated"), dietaryFatMonounsaturated = Self(rawValue: "HKQuantityTypeIdentifierDietaryFatMonounsaturated")
    public static let dietaryFatPolyunsaturated = Self(rawValue: "HKQuantityTypeIdentifierDietaryFatPolyunsaturated"), dietaryCholesterol = Self(rawValue: "HKQuantityTypeIdentifierDietaryCholesterol")
    public static let dietaryPotassium = Self(rawValue: "HKQuantityTypeIdentifierDietaryPotassium"), dietaryChloride = Self(rawValue: "HKQuantityTypeIdentifierDietaryChloride")
    public static let dietaryCalcium = Self(rawValue: "HKQuantityTypeIdentifierDietaryCalcium"), dietaryIron = Self(rawValue: "HKQuantityTypeIdentifierDietaryIron")
    public static let dietaryMagnesium = Self(rawValue: "HKQuantityTypeIdentifierDietaryMagnesium"), dietaryPhosphorus = Self(rawValue: "HKQuantityTypeIdentifierDietaryPhosphorus")
    public static let dietaryZinc = Self(rawValue: "HKQuantityTypeIdentifierDietaryZinc"), dietaryCopper = Self(rawValue: "HKQuantityTypeIdentifierDietaryCopper")
    public static let dietaryManganese = Self(rawValue: "HKQuantityTypeIdentifierDietaryManganese"), dietaryVitaminC = Self(rawValue: "HKQuantityTypeIdentifierDietaryVitaminC")
    public static let dietaryVitaminE = Self(rawValue: "HKQuantityTypeIdentifierDietaryVitaminE"), dietaryVitaminB6 = Self(rawValue: "HKQuantityTypeIdentifierDietaryVitaminB6")
    public static let dietaryThiamin = Self(rawValue: "HKQuantityTypeIdentifierDietaryThiamin"), dietaryRiboflavin = Self(rawValue: "HKQuantityTypeIdentifierDietaryRiboflavin")
    public static let dietaryNiacin = Self(rawValue: "HKQuantityTypeIdentifierDietaryNiacin"), dietaryPantothenicAcid = Self(rawValue: "HKQuantityTypeIdentifierDietaryPantothenicAcid")
    public static let dietaryVitaminA = Self(rawValue: "HKQuantityTypeIdentifierDietaryVitaminA"), dietaryVitaminB12 = Self(rawValue: "HKQuantityTypeIdentifierDietaryVitaminB12")
    public static let dietaryVitaminD = Self(rawValue: "HKQuantityTypeIdentifierDietaryVitaminD"), dietaryVitaminK = Self(rawValue: "HKQuantityTypeIdentifierDietaryVitaminK")
    public static let dietaryFolate = Self(rawValue: "HKQuantityTypeIdentifierDietaryFolate"), dietaryBiotin = Self(rawValue: "HKQuantityTypeIdentifierDietaryBiotin")
    public static let dietarySelenium = Self(rawValue: "HKQuantityTypeIdentifierDietarySelenium"), dietaryChromium = Self(rawValue: "HKQuantityTypeIdentifierDietaryChromium")
    public static let dietaryMolybdenum = Self(rawValue: "HKQuantityTypeIdentifierDietaryMolybdenum"), dietaryIodine = Self(rawValue: "HKQuantityTypeIdentifierDietaryIodine")
    public static let distanceCrossCountrySkiing = Self(rawValue: "HKQuantityTypeIdentifierDistanceCrossCountrySkiing"), distancePaddleSports = Self(rawValue: "HKQuantityTypeIdentifierDistancePaddleSports")
    public static let distanceRowing = Self(rawValue: "HKQuantityTypeIdentifierDistanceRowing"), distanceSkatingSports = Self(rawValue: "HKQuantityTypeIdentifierDistanceSkatingSports")
    public static let crossCountrySkiingSpeed = Self(rawValue: "HKQuantityTypeIdentifierCrossCountrySkiingSpeed"), paddleSportsSpeed = Self(rawValue: "HKQuantityTypeIdentifierPaddleSportsSpeed")
    public static let rowingSpeed = Self(rawValue: "HKQuantityTypeIdentifierRowingSpeed"), workoutEffortScore = Self(rawValue: "HKQuantityTypeIdentifierWorkoutEffortScore")
    public static let estimatedWorkoutEffortScore = Self(rawValue: "HKQuantityTypeIdentifierEstimatedWorkoutEffortScore"), appleSleepingBreathingDisturbances = Self(rawValue: "HKQuantityTypeIdentifierAppleSleepingBreathingDisturbances")
    public static let heartRateVariabilityRMSSD = Self(rawValue: "HKQuantityTypeIdentifierHeartRateVariabilityRMSSD")
}
public struct HKCategoryTypeIdentifier: RawRepresentable, Hashable, Sendable {
    public var rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let sleepAnalysis = Self(rawValue: "HKCategoryTypeIdentifierSleepAnalysis"), mindfulSession = Self(rawValue: "HKCategoryTypeIdentifierMindfulSession")
    public static let menstrualFlow = Self(rawValue: "HKCategoryTypeIdentifierMenstrualFlow"), intermenstrualBleeding = Self(rawValue: "HKCategoryTypeIdentifierIntermenstrualBleeding")
    public static let ovulationTestResult = Self(rawValue: "HKCategoryTypeIdentifierOvulationTestResult"), cervicalMucusQuality = Self(rawValue: "HKCategoryTypeIdentifierCervicalMucusQuality")
    public static let contraceptive = Self(rawValue: "HKCategoryTypeIdentifierContraceptive"), pregnancy = Self(rawValue: "HKCategoryTypeIdentifierPregnancy")
    public static let lactation = Self(rawValue: "HKCategoryTypeIdentifierLactation"), pregnancyTestResult = Self(rawValue: "HKCategoryTypeIdentifierPregnancyTestResult")
    public static let progesteroneTestResult = Self(rawValue: "HKCategoryTypeIdentifierProgesteroneTestResult"), infrequentMenstrualCycles = Self(rawValue: "HKCategoryTypeIdentifierInfrequentMenstrualCycles")
    public static let irregularMenstrualCycles = Self(rawValue: "HKCategoryTypeIdentifierIrregularMenstrualCycles"), persistentIntermenstrualBleeding = Self(rawValue: "HKCategoryTypeIdentifierPersistentIntermenstrualBleeding")
    public static let prolongedMenstrualPeriods = Self(rawValue: "HKCategoryTypeIdentifierProlongedMenstrualPeriods")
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
    public class func siemenUnit(with prefix: HKMetricPrefix) -> Self { self.init() }
    public class func moleUnit(with prefix: HKMetricPrefix, molarMass gramsPerMole: Double) -> Self { self.init() }
    public class func second() -> Self { self.init() }
    public class func hour() -> Self { self.init() }
    public class func meter() -> Self { self.init() }
    public class func gram() -> Self { self.init() }
    public class func liter() -> Self { self.init() }
    public class func kilocalorie() -> Self { self.init() }
    public class func degreeCelsius() -> Self { self.init() }
    public class func millimeterOfMercury() -> Self { self.init() }
    public class func watt() -> Self { self.init() }
    public class func decibelAWeightedSoundPressureLevel() -> Self { self.init() }
    public class func internationalUnit() -> Self { self.init() }
    public class func appleEffortScore() -> Self { self.init() }
    public func unitDivided(by unit: HKUnit) -> HKUnit { self }
    public func unitMultiplied(by unit: HKUnit) -> HKUnit { self }
    public required override init() {}
}
public class HKQuantity: NSObject, @unchecked Sendable {
    let value: Double
    public init(unit: HKUnit, doubleValue: Double) { value = doubleValue }
    public func doubleValue(for unit: HKUnit) -> Double { value }
    public func `is`(compatibleWith unit: HKUnit) -> Bool { true }
}
public let HKUnitMolarMassBloodGlucose: Double = 180.15588000005408
public class HKSource: NSObject, @unchecked Sendable {
    public let name: String
    public let bundleIdentifier: String
    init(name: String, bundleIdentifier: String) { self.name = name; self.bundleIdentifier = bundleIdentifier }
}
public class HKSourceRevision: NSObject, @unchecked Sendable {
    public let source: HKSource
    public let productType: String?
    public let operatingSystemVersion: OperatingSystemVersion
    /// Apple's own sources have a bundle identifier that starts with com.apple.health.
    public init(source name: String, productType: String?, bundle: String = "com.apple.health.3A1B", system: OperatingSystemVersion = OperatingSystemVersion(majorVersion: 27, minorVersion: 1, patchVersion: 0)) {
        source = HKSource(name: name, bundleIdentifier: bundle); self.productType = productType; operatingSystemVersion = system
    }
}
public class HKDevice: NSObject, @unchecked Sendable {
    public let name: String?, manufacturer: String?, model: String?, hardwareVersion: String?, firmwareVersion: String?, softwareVersion: String?, localIdentifier: String?, udiDeviceIdentifier: String?
    public init(name: String?, manufacturer: String?, model: String?, hardwareVersion: String?, firmwareVersion: String?, softwareVersion: String?, localIdentifier: String?, udiDeviceIdentifier: String?) {
        self.name = name; self.manufacturer = manufacturer; self.model = model; self.hardwareVersion = hardwareVersion
        self.firmwareVersion = firmwareVersion; self.softwareVersion = softwareVersion; self.localIdentifier = localIdentifier; self.udiDeviceIdentifier = udiDeviceIdentifier
    }
}
open class HKObject: NSObject, @unchecked Sendable {
    public let uuid = UUID()
    public let metadata: [String: Any]?
    public let sourceRevision: HKSourceRevision
    public let device: HKDevice?
    init(metadata: [String: Any]?, source: HKSourceRevision, device: HKDevice?) { self.metadata = metadata; sourceRevision = source; self.device = device }
}
open class HKSample: HKObject {
    public let sampleType: HKSampleType
    public let startDate: Date
    public let endDate: Date
    init(type: HKSampleType, start: Date, end: Date, metadata: [String: Any]?, source: HKSourceRevision, device: HKDevice?) {
        sampleType = type; startDate = start; endDate = end
        super.init(metadata: metadata, source: source, device: device)
    }
}
public let iPhoneSource = HKSourceRevision(source: "Sam’s iPhone", productType: "iPhone16,1")
public let watchSource = HKSourceRevision(source: "Sam’s Apple Watch", productType: "Watch7,1")
public class HKQuantitySample: HKSample {
    public let quantity: HKQuantity
    public init(type: HKQuantityType, quantity: HKQuantity, start: Date, end: Date, metadata: [String: Any]? = nil, source: HKSourceRevision = watchSource, device: HKDevice? = nil) {
        self.quantity = quantity
        super.init(type: type, start: start, end: end, metadata: metadata, source: source, device: device)
    }
}
public class HKCategorySample: HKSample {
    public let value: Int
    public init(type: HKCategoryType, value: Int, start: Date, end: Date, metadata: [String: Any]? = nil, source: HKSourceRevision = watchSource, device: HKDevice? = nil) {
        self.value = value
        super.init(type: type, start: start, end: end, metadata: metadata, source: source, device: device)
    }
}
/// Samples that belong together: the nutrients of one food entry.
public class HKCorrelation: HKSample {
    public let objects: Set<HKSample>
    public init(type: HKCorrelationType, start: Date, end: Date, objects: Set<HKSample>, metadata: [String: Any]? = nil, source: HKSourceRevision = iPhoneSource, device: HKDevice? = nil) {
        self.objects = objects
        super.init(type: type, start: start, end: end, metadata: metadata, source: source, device: device)
    }
}
public class HKWorkout: HKSample {
    public let workoutActivityType: HKWorkoutActivityType
    public var duration: TimeInterval { endDate.timeIntervalSince(startDate) }
    private let totals: [String: HKStatistics]
    public init(activityType: HKWorkoutActivityType, start: Date, end: Date, metadata: [String: Any]? = nil, source: HKSourceRevision = watchSource, device: HKDevice? = nil, statistics: [HKQuantityTypeIdentifier: HKStatistics] = [:]) {
        workoutActivityType = activityType
        totals = Dictionary(uniqueKeysWithValues: statistics.map { ($0.key.rawValue, $0.value) })
        super.init(type: HKObjectType.workoutType(), start: start, end: end, metadata: metadata, source: source, device: device)
    }
    /// What Health worked out for the workout from the samples recorded during it.
    public func statistics(for quantityType: HKQuantityType) -> HKStatistics? { totals[quantityType.identifier] }
}
public enum HKWorkoutActivityType: UInt, Sendable {
    case americanFootball = 1, archery, australianFootball, badminton, baseball, basketball, bowling, boxing, climbing, cricket, crossTraining, curling, cycling, dance, danceInspiredTraining, elliptical, equestrianSports, fencing, fishing, functionalStrengthTraining, golf, gymnastics, handball, hiking, hockey, hunting, lacrosse, martialArts, mindAndBody, mixedMetabolicCardioTraining, paddleSports, play, preparationAndRecovery, racquetball, rowing, rugby, running, sailing, skatingSports, snowSports, soccer, softball, squash, stairClimbing, surfingSports, swimming, tableTennis, tennis, trackAndField, traditionalStrengthTraining, volleyball, walking, waterFitness, waterPolo, waterSports, wrestling, yoga, barre, coreTraining, crossCountrySkiing, downhillSkiing, flexibility, highIntensityIntervalTraining, jumpRope, kickboxing, pilates, snowboarding, stairs, stepTraining, wheelchairWalkPace, wheelchairRunPace, taiChi, mixedCardio, handCycling, discSports, fitnessGaming, cardioDance, socialDance, pickleball, cooldown
    case other = 3000
}
public let HKMetadataKeyTimeZone: String = "HKTimeZone"
public let HKMetadataKeyFoodType: String = "HKFoodType"
public let HKMetadataKeyMenstrualCycleStart: String = "HKMenstrualCycleStart"

public class HKQueryAnchor: NSObject, NSSecureCoding, @unchecked Sendable {
    let position: Int
    init(position: Int) { self.position = position }
    public static var supportsSecureCoding: Bool { true }
    public func encode(with coder: NSCoder) { coder.encode(position, forKey: "position") }
    public required init?(coder: NSCoder) { position = coder.decodeInteger(forKey: "position") }
}
public class HKDeletedObject: NSObject, @unchecked Sendable {
    public let uuid: UUID
    init(uuid: UUID) { self.uuid = uuid }
}
public struct HKQueryOptions: OptionSet, Sendable {
    public var rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let strictStartDate = Self(rawValue: 1), strictEndDate = Self(rawValue: 2)
}
open class HKQuery: NSObject, @unchecked Sendable {
    public class func predicateForSamples(withStart startDate: Date?, end endDate: Date?, options: HKQueryOptions = []) -> NSPredicate {
        let predicate = NSPredicate(value: true)
        FakeHealth.shared.remember(predicate, startDate, endDate, options)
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
    let sum: Double?, average: Double?, maximum: Double?
    init(start: Date, sum: Double) { startDate = start; self.sum = sum; average = nil; maximum = nil }
    /// The statistics of a workout, for the checks.
    public init(sum: Double? = nil, average: Double? = nil, maximum: Double? = nil) { startDate = Date(timeIntervalSince1970: 0); self.sum = sum; self.average = average; self.maximum = maximum }
    public func sumQuantity() -> HKQuantity? { sum.map { HKQuantity(unit: .count(), doubleValue: $0) } }
    public func averageQuantity() -> HKQuantity? { average.map { HKQuantity(unit: .count(), doubleValue: $0) } }
    public func maximumQuantity() -> HKQuantity? { maximum.map { HKQuantity(unit: .count(), doubleValue: $0) } }
}
public class HKSampleQuery: HKQuery {
    let type: HKSampleType, predicate: NSPredicate?, limit: Int
    let handler: @Sendable (HKSampleQuery, [HKSample]?, (any Error)?) -> Void
    /// The sort descriptors are not looked at: see FakeHealth.run.
    public init(sampleType: HKSampleType, predicate: NSPredicate?, limit: Int, sortDescriptors: [NSSortDescriptor]?, resultsHandler: @escaping @Sendable (HKSampleQuery, [HKSample]?, (any Error)?) -> Void) {
        type = sampleType; self.predicate = predicate; self.limit = limit; handler = resultsHandler
    }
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
        // The real framework ends the app on this: access to a correlation goes by the types inside it.
        precondition(!typesToRead.contains(where: { $0 is HKCorrelationType }), "Health refuses a request to read a correlation type")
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
