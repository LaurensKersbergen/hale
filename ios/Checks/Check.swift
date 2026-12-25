// Runs the iPhone app's pairing and sync code against a real Hale server.
// Apple Health, the Keychain and UIKit are in-memory stand-ins; everything else is the app's own code.
//
// usage: check <server url> <owner key>
import Foundation
import HealthKit
import Security
import UIKit

/// Answers chosen deliveries of history in place of the server, which never sees them.
final class Refusals: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var countdown = 0
    nonisolated(unsafe) private static var status = 0
    nonisolated(unsafe) private static var _given = 0
    nonisolated(unsafe) private static var counted = Set<Data>()
    nonisolated(unsafe) private static var busyFor = 0
    static var given: Int { lock.withLock { _given } }

    /// Refuses the nth delivery of history from now with this status, and no other.
    static func refuse(_ nth: Int, with code: Int) { lock.withLock { countdown = nth; status = code; _given = 0; counted = []; busyFor = 0 } }
    /// A server that is too busy: the next deliveries of history all hear to come back in a second.
    static func busy(for deliveries: Int) { lock.withLock { busyFor = deliveries; status = 503; _given = 0 } }

    override class func canInit(with request: URLRequest) -> Bool {
        guard request.value(forHTTPHeaderField: "X-Hale-Sync-Type") == "historical", request.value(forHTTPHeaderField: "X-Refused") == nil else { return false }
        return lock.withLock {
            if busyFor > 0 { return true }
            // URLSession may ask more than once about one request; only the chosen one is answered.
            guard countdown > 0 else { return false }
            // On Linux it asks twice about every request, which must not count as two.
            if let body = request.httpBody, !counted.insert(body).inserted { return false }
            countdown -= 1
            return countdown == 0
        }
    }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let busy = Refusals.lock.withLock {
            Refusals._given += 1
            Refusals.busyFor -= 1
            return Refusals.busyFor >= 0
        }
        if busy { return answer(["Retry-After": "1"]) }
        // Late, so that the deliveries that left after this one are stored before it fails.
        #if canImport(Darwin)
        Thread.sleep(forTimeInterval: 1)
        answer()
        #else
        // Here every request of a session starts on one queue: sleeping on it would hold up the others.
        DispatchQueue.global().asyncAfter(deadline: .now() + 1) { self.answer() }
        #endif
    }
    private func answer(_ extra: [String: String] = [:]) {
        let response = HTTPURLResponse(url: request.url!, statusCode: Refusals.lock.withLock { Refusals.status }, httpVersion: "HTTP/1.1", headerFields: extra.merging(["Content-Type": "application/json"]) { $1 })!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"error":"Refused by the check."}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@main @MainActor
struct Check {
    static var failures = 0

    static func expect(_ ok: Bool, _ what: String, _ detail: @autoclosure () -> String = "") {
        if ok { print("  ok    \(what)") } else { failures += 1; print("  FAIL  \(what) \(detail())") }
    }

    // MARK: The owner's side, over plain HTTP

    static var base = ""
    static var cookie = ""

    static func call(_ method: String, _ path: String, body: [String: Any]? = nil, bearer: String? = nil) async -> (Int, [String: Any]) {
        var request = URLRequest(url: URL(string: base + path)!)
        request.httpMethod = method
        if let body {
            request.httpBody = try! JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let bearer { request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") } else if !cookie.isEmpty { request.setValue(cookie, forHTTPHeaderField: "Cookie") }
        let (data, response) = try! await URLSession.shared.data(for: request)
        let http = response as! HTTPURLResponse
        if let set = http.value(forHTTPHeaderField: "Set-Cookie"), let first = set.split(separator: ";").first { cookie = String(first) }
        return (http.statusCode, (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:])
    }

    static func day(_ date: Date, in zone: TimeZone = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = zone; f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    static func main() async {
        setvbuf(stdout, nil, _IONBF, 0)
        // Before the first request: on Linux a session keeps the list from when it was made, and
        // asks what was registered first.
        _ = URLProtocol.registerClass(Refusals.self)
        _ = URLProtocol.registerClass(Outage.self)
        base = CommandLine.arguments[1]
        let ownerKey = CommandLine.arguments[2]
        let health = FakeHealth.shared
        let model = AppModel.shared

        print("Time zone of this run: \(TimeZone.current.identifier)")
        print("1. Reading what a person scans or types")
        let scanned = PairingLink(text: " hale://pair?s=https%3A%2F%2Fhale.tail1a2b3.ts.net&c=ABCD2345\n")
        expect(scanned?.server.absoluteString == "https://hale.tail1a2b3.ts.net" && scanned?.code == "ABCD2345", "a scanned code gives server and code")
        let typedLan = PairingLink(server: "192.168.1.20:4319/", code: "abcd-2345")
        expect(typedLan?.server.absoluteString == "http://192.168.1.20:4319" && typedLan?.code == "ABCD2345", "a typed home-network address becomes http, the code is tidied", "\(String(describing: typedLan))")
        expect(PairingLink(server: "hale.example.com", code: "ABCD 2345")?.server.absoluteString == "https://hale.example.com", "a typed public address becomes https")
        expect(PairingLink(server: "mac-mini.local:4319", code: "x")?.server.scheme == "http", "a .local name becomes http")
        expect(PairingLink(text: "https://example.com/?s=x&c=y") == nil && PairingLink(text: "hale://pair?s=x") == nil && PairingLink(server: "", code: "x") == nil, "anything else is refused")

        print("1b. Dates and request bodies")
        var wrongDates: [String] = []
        for name in ["Europe/Amsterdam", "America/Los_Angeles", "Asia/Kathmandu", "Australia/Lord_Howe", "America/St_Johns", "UTC"] {
            let zone = TimeZone(identifier: name)!
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.calendar = Calendar(identifier: .gregorian)
            formatter.timeZone = zone
            formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ssXXXXX"
            // From 1970 to 2100 in steps that hit every hour and month, and the hours around the
            // ends of years and of February.
            var moments = (0..<4000).map { Double($0) * 1_025_999.37 }
            for year in [2000, 2023, 2024, 2025, 2100] {
                for text in ["\(year)-01-01T00:00:00Z", "\(year)-03-01T00:00:00Z"] {
                    let edge = ISO8601DateFormatter().date(from: text)!.timeIntervalSince1970
                    moments += (-30...30).map { edge + Double($0) * 1800 - 0.5 }
                }
            }
            for moment in moments {
                let date = Date(timeIntervalSince1970: moment)
                if Stamp.string(date, in: zone) != formatter.string(from: date) { wrongDates.append("\(name) \(moment): \(Stamp.string(date, in: zone)) is not \(formatter.string(from: date))") }
            }
        }
        expect(wrongDates.isEmpty, "dates are written exactly as DateFormatter writes them, in six time zones", "\(wrongDates.count) wrong, such as \(wrongDates.prefix(3))")
        let long = Data(String(repeating: "{\"type\":\"HKQuantityTypeIdentifierHeartRate\",\"value\":61}", count: 5000).utf8)
        let packed = Gzip.pack(long)
        #if canImport(zlib)
        expect(packed != nil && packed!.count < long.count / 9 && packed!.prefix(2) == Data([0x1f, 0x8b]), "a request body is gzipped", "\(long.count) -> \(packed?.count ?? -1)")
        #else
        print("  --    zlib is not installed here: request bodies go out plain")
        expect(packed == nil, "without zlib nothing claims to be gzipped")
        #endif

        print("2. Pairing that cannot work")
        await model.pair(PairingLink(server: base, code: "WRNG2345")!)
        expect(model.connection == nil && model.problem == "This pairing code is wrong or has expired. Choose Pair iPhone again for a new one.", "a wrong code shows the server's explanation", "\(String(describing: model.problem))")
        await model.pair(PairingLink(server: "http://127.0.0.1:9", code: "ABCD2345")!)
        expect(model.connection == nil && (model.problem ?? "").contains("cannot reach 127.0.0.1"), "an unreachable server says so", "\(String(describing: model.problem))")
        expect(health.authorizations == 0 && FakeKeychain.shared.count == 0, "nothing was read from Health or stored before pairing succeeded")

        // What Apple Health holds. dayA is yesterday, dayB the day before.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let dayA = calendar.date(byAdding: .day, value: -1, to: calendar.startOfDay(for: Date()))!
        let dayB = calendar.date(byAdding: .day, value: -1, to: dayA)!
        func at(_ day: Date, _ hour: Int, _ minute: Int = 0) -> Date { calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day)! }
        @discardableResult
        func quantity(_ id: HKQuantityTypeIdentifier, _ value: Double, _ start: Date, _ end: Date? = nil, zone: String? = nil, source: HKSourceRevision = watchSource, device: HKDevice? = nil) -> HKSample {
            let sample = HKQuantitySample(type: HKQuantityType(id), quantity: HKQuantity(unit: .count(), doubleValue: value), start: start, end: end ?? start, metadata: zone.map { [HKMetadataKeyTimeZone: $0] }, source: source, device: device)
            health.add(sample)
            return sample
        }
        // Another app wrote these to Health on the iPhone. The iPhone measured nothing.
        let withings = HKSourceRevision(source: "Withings", productType: "iPhone16,1", bundle: "com.withings.wiscaleNG")
        let oura = HKSourceRevision(source: "Oura", productType: "iPhone16,1", bundle: "com.ouraring.oura")
        let ring = HKDevice(name: "Oura Ring", manufacturer: "Oura", model: "Oura Ring Gen3", hardwareVersion: nil, firmwareVersion: nil, softwareVersion: "3.1", localIdentifier: nil, udiDeviceIdentifier: nil)
        func sleep(_ stage: Int, _ start: Date, _ end: Date) { health.add(HKCategorySample(type: HKCategoryType(.sleepAnalysis), value: stage, start: start, end: end)) }

        quantity(.stepCount, 900, at(dayA, 8, 10), at(dayA, 8, 20))
        quantity(.stepCount, 300, at(dayA, 8, 40), at(dayA, 8, 50), source: iPhoneSource)
        quantity(.stepCount, 800, at(dayA, 9, 15), at(dayA, 9, 25))
        quantity(.stepCount, 6100, at(dayB, 12, 0), at(dayB, 12, 50))
        quantity(.appleExerciseTime, 22, at(dayA, 8, 5), at(dayA, 8, 27))
        quantity(.restingHeartRate, 52, at(dayA, 7))
        quantity(.vo2Max, 46.2, at(dayB, 18))
        quantity(.bodyMass, 78.0, at(dayA, 7), source: withings)
        // Weighed in Los Angeles at a moment that is already dayA here but still dayB over there.
        let abroad = at(dayA, 6, 30)
        quantity(.bodyMass, 78.4, abroad, zone: "America/Los_Angeles", source: withings)
        // A weigh-in three years back, with nothing in between: the history reaches it all the same.
        quantity(.bodyMass, 84.0, calendar.date(byAdding: .year, value: -3, to: at(dayA, 7))!, source: withings)
        quantity(.bodyFatPercentage, 0.175, at(dayA, 7))
        quantity(.waistCircumference, 84.5, at(dayA, 7), source: HKSourceRevision(source: "Zepp", productType: "Watch6,2"))
        // Kinds beyond the nine of the briefing: raw readings, an additive kind, one the server
        // has no name for yet, and a mindful session.
        let pulse = quantity(.heartRate, 58, at(dayA, 10))
        quantity(.heartRate, 64, at(dayA, 10, 5))
        quantity(.heartRate, 71, at(dayA, 10, 10))
        quantity(.respiratoryRate, 14, at(dayA, 3), source: oura, device: ring)
        quantity(.activeEnergyBurned, 40, at(dayA, 8, 10), at(dayA, 8, 20))
        quantity(.activeEnergyBurned, 15.5, at(dayA, 8, 30), at(dayA, 8, 40))
        quantity(.dietaryProtein, 30, at(dayA, 13))
        quantity(.dietaryCalcium, 200, at(dayA, 13))
        health.add(HKCategorySample(type: HKCategoryType(.mindfulSession), value: 0, start: at(dayA, 21), end: at(dayA, 21, 10)))
        // Enough heart rate variability readings to need several requests of 5000.
        // The one day with a night has the average of what was measured asleep.
        var hrvByDay: [String: [Double]] = [:]
        var hrvAsleep: [Double] = []
        let asleep = [(at(dayB, 23), at(dayA, 3)), (at(dayA, 3, 10), at(dayA, 6, 40))]
        for i in 0..<12_000 {
            let when = at(dayA, 12).addingTimeInterval(-Double(i) * 200)
            let value = 40 + Double(i % 20)
            quantity(.heartRateVariabilitySDNN, value, when)
            hrvByDay[day(when), default: []].append(value)
            if asleep.contains(where: { $0.0 <= when && when < $0.1 }) { hrvAsleep.append(value) }
        }
        hrvByDay[day(dayA)] = hrvAsleep
        sleep(3, at(dayB, 23), at(dayA, 2))
        sleep(4, at(dayA, 2), at(dayA, 3))
        sleep(2, at(dayA, 3), at(dayA, 3, 10))
        sleep(5, at(dayA, 3, 10), at(dayA, 6, 40))
        health.add(HKWorkout(activityType: .traditionalStrengthTraining, start: at(dayB, 17), end: at(dayB, 17, 45)))
        health.add(HKWorkout(activityType: .running, start: at(dayA, 7), end: at(dayA, 7, 30), statistics: [
            .activeEnergyBurned: HKStatistics(sum: 412), .distanceWalkingRunning: HKStatistics(sum: 7100), .heartRate: HKStatistics(average: 151, maximum: 174),
        ]))
        // A meal as a food app logs it: one entry in Health that groups its nutrients. And the
        // first day of a period in the cycle log.
        func nutrient(_ id: HKQuantityTypeIdentifier, _ value: Double) -> HKSample {
            HKQuantitySample(type: HKQuantityType(id), quantity: HKQuantity(unit: .count(), doubleValue: value), start: at(dayA, 13, 30), end: at(dayA, 13, 30), source: iPhoneSource)
        }
        let lunch = HKCorrelation(type: HKCorrelationType(.food), start: at(dayA, 13, 30), end: at(dayA, 13, 30), objects: [nutrient(.dietaryEnergyConsumed, 420), nutrient(.dietaryProtein, 24)], metadata: [HKMetadataKeyFoodType: "Lentil soup"])
        health.add(lunch)
        let period = HKCategorySample(type: HKCategoryType(.menstrualFlow), value: 3, start: at(dayA, 9), end: at(dayA, 9), metadata: [HKMetadataKeyMenstrualCycleStart: true], source: iPhoneSource)
        health.add(period)
        // Everything that is sent sample by sample. Steps, exercise minutes and active energy are not: they go as hourly totals.
        // The last two are the meal and the cycle entry.
        let individual = 12_000 + 1 + 1 + 3 + 1 + 1 + 4 + 2 + 3 + 1 + 2 + 1 + 1 + 1

        // What the server's delivery log says arrived, per kind, and how each delivery was described.
        func deliveries(after id: Int = 0) async -> [[String: Any]] {
            let (_, log) = await call("GET", "/api/sync-runs?limit=500")
            return (log["runs"] as? [[String: Any]] ?? []).filter { ($0["id"] as? NSNumber)?.intValue ?? 0 > id }
        }
        func arrived(_ runs: [[String: Any]]) -> [String: Int] {
            var out: [String: Int] = [:]
            for run in runs {
                let counts = (run["received"] as? [String: Any]) ?? [:]
                for (kind, n) in counts { out[kind, default: 0] += (n as? NSNumber)?.intValue ?? 0 }
            }
            return out
        }
        func text(_ row: [String: Any], _ key: String) -> String { (row[key] as? String) ?? "?" }
        func removals(_ runs: [[String: Any]]) -> Int { runs.map { ($0["deleted"] as? NSNumber)?.intValue ?? 0 }.reduce(0, +) }
        func size(_ run: [String: Any]) -> Int { arrived([run]).values.reduce(0, +) + removals([run]) }
        func isDescribed(_ run: [String: Any]) -> Bool {
            let kind = ["live", "historical"].contains(text(run, "kind"))
            let cause = ["app_open", "observer"].contains(text(run, "cause"))
            return kind && cause && UUID(uuidString: text(run, "session")) != nil
        }
        func newest(_ runs: [[String: Any]]) -> Int { runs.map { ($0["id"] as? NSNumber)?.intValue ?? 0 }.max() ?? 0 }

        print("3. Pairing with the code the server shows")
        let (loginStatus, _) = await call("POST", "/api/login", body: ["key": ownerKey])
        expect(loginStatus == 200, "the owner signs in")
        let (_, pairing) = await call("POST", "/api/pairing", body: [:])
        let link = PairingLink(text: pairing["link"] as? String ?? "")
        expect(link != nil, "the app understands the server's pairing link", "\(pairing)")
        // One delivery of history finds the server restarting. It is sent again, and nobody notices.
        Refusals.refuse(3, with: 503)
        await model.pair(link!)
        while model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        expect(model.problem == nil, "no problem reported", "\(String(describing: model.problem))")
        expect(Refusals.given == 1, "although the server was away for one request, which was sent again", "\(Refusals.given)")
        expect(UIApplication.shared.keptAwake == 1 && !UIApplication.shared.isIdleTimerDisabled, "the screen stayed on while the history was sent, and may go off again", "\(UIApplication.shared.keptAwake)")
        expect(model.connection?.token.hasPrefix("hale_w_") == true, "the phone holds a write-only token")
        expect(FakeKeychain.shared.count == 1 && FakeKeychain.shared.accessibility == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, "the connection is in the Keychain, readable after first unlock, this device only")
        expect(ConnectionStore.load() == (model.connection), "the stored connection reads back identically")
        expect(model.hasSentData && model.lastSync != nil, "the app reports that data was sent")
        expect(model.history == 1 && model.sent > 0, "and that the whole history is there", "\(model.history), \(model.sent) sent")
        expect(model.historyReach == nil && model.hasRecentHistory && !model.isSendingHistory && !model.isCheckingNew, "with nothing left to send, nothing is said to be on its way", "\(String(describing: model.historyReach))")
        // A new feed first walks to the end of what Health has, to find the anchor of this moment
        // (served), and then sends the history from the newest sample back (historyServed). The
        // sample on the edge of two requests is sent in both.
        // Samples from the last days show it where to start walking, so it never passes all of them.
        let passed = health.served
        expect(passed < individual, "the way to the anchor starts at the newest samples, not at the beginning", "served \(passed) of \(individual)")
        let historyRead = health.historyServed
        expect(historyRead >= individual && historyRead <= individual + 10, "the history was read once, newest first", "read \(historyRead), expected \(individual) plus the edges")
        // Meals are the one feed Health cannot wake the app for: their nutrients do that.
        let kinds = Feed.all.filter { $0.isObserved }.count
        expect(kinds > 100 && kinds == Feed.all.count - 1 && health.observerCount == kinds && health.backgroundDeliveryTypes.count == kinds, "background delivery is on for all \(kinds) kinds of data that have one", "\(health.observerCount) observers, \(health.backgroundDeliveryTypes.count) types")

        print("4. What arrived on the server")
        let (_, status) = await call("GET", "/api/status")
        let tokens = status["tokens"] as? [[String: Any]] ?? []
        expect(tokens.count == 1 && tokens[0]["name"] as? String == "iPhone" && tokens[0]["scope"] as? String == "write", "the server lists this iPhone with write-only access", "\(tokens)")
        let (_, reader) = await call("POST", "/api/tokens", body: ["name": "check", "scope": "read"])
        let read = reader["token"] as? String ?? ""
        func values() async -> [String: [String: Any]] {
            let (_, table) = await call("GET", "/api/metrics?days=40&metrics=steps,exercise_min,resting_hr,hrv,vo2max,weight,body_fat,waist,sleep_min,sleep_deep_min,sleep_rem_min", bearer: read)
            var out: [String: [String: Any]] = [:]
            for row in table["rows"] as? [[String: Any]] ?? [] { out[row["day"] as? String ?? ""] = row }
            return out
        }
        func number(_ rows: [String: [String: Any]], _ date: Date, _ metric: String) -> Double? { (rows[day(date)]?[metric] as? NSNumber)?.doubleValue }
        var rows = await values()
        let a = day(dayA), b = day(dayB)
        expect(number(rows, dayA, "steps") == 2000 && number(rows, dayB, "steps") == 6100, "steps per day (\(a): 2000, \(b): 6100)", "\(String(describing: rows[a]))")
        expect(number(rows, dayA, "exercise_min") == 22, "exercise minutes")
        expect(number(rows, dayA, "resting_hr") == 52 && number(rows, dayB, "vo2max") == 46.2, "resting heart rate and VO2 max")
        expect(number(rows, dayA, "weight") == 78.0 && number(rows, dayB, "weight") == 78.4, "weight, with the Los Angeles weigh-in on its own local day", "\(String(describing: rows[a]?["weight"])) \(String(describing: rows[b]?["weight"]))")
        expect(number(rows, dayA, "body_fat") == 17.5 && number(rows, dayA, "waist") == 84.5, "body fat as a percentage, and waist", "\(String(describing: rows[a]))")
        expect(number(rows, dayA, "sleep_min") == 450 && number(rows, dayA, "sleep_deep_min") == 60 && number(rows, dayA, "sleep_rem_min") == 210, "the night: 7h30 asleep, 1h deep, 3h30 REM", "\(String(describing: rows[a]))")
        let hrvWrong = hrvByDay.filter { key, list in
            let got = (rows[key]?["hrv"] as? NSNumber)?.doubleValue ?? -1
            return abs(got - list.reduce(0, +) / Double(list.count)) > 0.51
        }
        expect(hrvByDay.count >= 28 && hrvWrong.isEmpty, "all 12,000 HRV readings arrived: the average is right on each of \(hrvByDay.count) days, and that of the night is of the sleep", "wrong: \(hrvWrong.keys.sorted())")
        let (_, sessions) = await call("GET", "/api/workouts?days=5", bearer: read)
        let workouts = (sessions["workouts"] as? [[String: Any]] ?? []).map { "\($0["day"] ?? "") \($0["type"] ?? "") \($0["minutes"] ?? "") \(($0["strength"] as? NSNumber)?.boolValue == true ? "strength" : "-")" }
        expect(workouts == ["\(b) Traditional Strength Training 45 strength", "\(a) Running 30 -"], "workouts, with the strength session recognised", "\(workouts)")
        let (briefingStatus, briefing) = await call("GET", "/api/briefing", bearer: read)
        expect(briefingStatus == 200 && (briefing["text"] as? String ?? "").contains("Longevity briefing"), "an agent can read a briefing built from this data")

        print("4b. Everything Apple Health holds, and where it came from")
        var runs = await deliveries()
        var got = arrived(runs)
        expect(["heart_rate", "respiratory_rate", "dietary_protein", "mindful_min"].map { got[$0] ?? 0 } == [3, 1, 1, 1], "kinds outside the briefing arrive: heart rate, breathing, food, mindful minutes", "\(got)")
        expect(got["active_energy"] == 1 && got["exercise_min"] == 1, "active energy arrives as one hourly total, merged by Apple Health, and each total is sent once", "\(got)")
        expect(got["dietary_calcium"] == 1, "a kind the server has no name for is kept as well", "\(got)")
        expect(got["weight"] == 3, "a weigh-in from three years back, with nothing in between, arrives too", "\(got)")
        expect((got["hrv"] ?? 0) >= 12_000 && runs.allSatisfy { size($0) <= 5000 }, "with the app open a request carries at most 5000 records", "\(runs.map(size))")
        let sorts = Set(runs.map { text($0, "kind") })
        expect(runs.allSatisfy(isDescribed) && sorts == ["live", "historical"], "every delivery says whether it is history or new, what caused it, and which sync it belongs to", "\(runs.prefix(3))")
        func source(_ name: String) async -> [String: Any] {
            let (_, now) = await call("GET", "/api/status")
            return (now["sources"] as? [[String: Any]] ?? []).first { $0["name"] as? String == name } ?? [:]
        }
        let watch = await source("Sam’s Apple Watch")
        let facts = ["device_type", "device_model", "manufacturer", "software", "app_id"]
        expect(facts.map { text(watch, $0) } == ["watch", "Watch7,1", "Apple Inc.", "27.1", "com.apple.health.3A1B"], "an Apple Watch reading names the watch, its software and the app", "\(watch)")
        let scale = await source("Withings")
        expect(text(scale, "app_id") == "com.withings.wiscaleNG" && text(scale, "device_model") == "" && text(scale, "device_type") != "phone", "a reading another app wrote does not name the iPhone it passed through", "\(scale)")
        let worn = await source("Oura")
        expect(facts.map { text(worn, $0) } == ["ring", "Oura Ring Gen3", "Oura", "3.1", "com.ouraring.oura"], "but it does name the device that app attached", "\(worn)")

        print("4c. A meal and the cycle log")
        func logged(_ category: String) async -> [[String: Any]] {
            let (_, found) = await call("GET", "/api/events?category=\(category)&days=5", bearer: read)
            return found["events"] as? [[String: Any]] ?? []
        }
        func amount(_ details: [String: Any], _ key: String) -> Double? { (details[key] as? NSNumber)?.doubleValue }
        let meals = await logged("meal")
        let nutrients = meals.first?["details"] as? [String: Any] ?? [:]
        let mealRight = amount(nutrients, "dietary_energy_consumed_kcal") == 420 && amount(nutrients, "dietary_protein_g") == 24 && nutrients["food"] as? String == "Lentil soup"
        expect(got["events"] == 2 && meals.count == 1 && meals.first?["type"] as? String == "food" && mealRight, "a meal arrives as one event with the nutrients Health groups in it", "\(got) \(meals)")
        var cycle = await logged("menstrual_cycle")
        let flow = cycle.first?["details"] as? [String: Any] ?? [:]
        let flowRight = amount(flow, "value") == 3 && flow["label"] as? String == "medium" && (flow["cycle_start"] as? NSNumber)?.boolValue == true
        expect(cycle.count == 1 && cycle.first?["type"] as? String == "menstrual_flow" && flowRight, "an entry in the cycle log arrives as an event: the kind, its value and what the value means", "\(cycle)")

        print("5. Syncing again sends nothing twice")
        await model.sync()
        expect(health.served == passed && health.historyServed == historyRead, "no sample was read a second time", "served \(health.served), history \(health.historyServed)")
        rows = await values()
        expect(number(rows, dayA, "steps") == 2000 && number(rows, dayA, "sleep_min") == 450, "the totals on the server did not change")

        print("5b. Asking twice at once makes one sync")
        let before5b = newest(await deliveries())
        async let first5b: Void = model.sync()
        async let second5b: Void = model.sync()
        _ = await (first5b, second5b)
        let sessions5b = Set(await deliveries(after: before5b).map { text($0, "session") })
        expect(sessions5b.count == 1, "opening the app while it syncs asks for nothing the running sync does not do", "\(sessions5b.count) syncs")

        print("6. New data while the app is in the background")
        var seen = newest(await deliveries())
        UIApplication.shared.applicationState = .background
        let weighIn = quantity(.bodyMass, 77.6, at(dayA, 8))
        quantity(.stepCount, 400, at(dayA, 10), at(dayA, 10, 10))
        await health.deliverInBackground()
        while model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        rows = await values()
        expect(health.served == passed + 1 && health.historyServed == historyRead, "only the new weigh-in was read", "served \(health.served), history \(health.historyServed)")
        expect(number(rows, dayA, "weight") == 77.6 && number(rows, dayA, "steps") == 2400, "the server has the new weight and step total", "\(String(describing: rows[a]))")
        runs = await deliveries(after: seen)
        expect(!runs.isEmpty && runs.allSatisfy { text($0, "kind") == "live" && text($0, "cause") == "observer" }, "the server knows Apple Health woke the app for it", "\(runs)")

        print("6b. Samples removed from Apple Health")
        seen = newest(await deliveries())
        let (_, before6b) = await call("GET", "/api/status")
        health.delete(weighIn)
        health.delete(pulse)
        await health.deliverInBackground()
        while model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        rows = await values()
        runs = await deliveries(after: seen)
        let (_, after6b) = await call("GET", "/api/status")
        func readings(_ status: [String: Any]) -> Int { ((status["archive"] as? [String: Any])?["readings"] as? NSNumber)?.intValue ?? -1 }
        expect(removals(runs) == 2 && readings(after6b) == readings(before6b) - 2, "the server removed the same two readings", "\(runs) \(readings(before6b)) -> \(readings(after6b))")
        expect(number(rows, dayA, "weight") == 78.0, "and the day's weight is the earlier weigh-in again", "\(String(describing: rows[a]))")
        expect(health.served == passed + 1, "nothing else was read for it", "served \(health.served)")

        print("6c. An entry removed from the cycle log")
        seen = newest(await deliveries())
        health.delete(period)
        await health.deliverInBackground()
        while model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        runs = await deliveries(after: seen)
        cycle = await logged("menstrual_cycle")
        let mealsLeft = await logged("meal")
        expect(removals(runs) == 1 && cycle.isEmpty && mealsLeft.count == 1, "the server removed the entry as well, and the meal is still there", "\(runs) \(cycle)")
        UIApplication.shared.applicationState = .active

        print("7. A locked phone")
        health.locked = true
        let before = model.lastSync
        await model.sync()
        expect(model.problem == nil && model.connection != nil && model.lastSync == before, "Health is unreadable while locked: the app waits quietly")
        health.locked = false

        print("8. Revoked on the server")
        let (revoked, _) = await call("DELETE", "/api/tokens/\(tokens[0]["id"] ?? 0)")
        expect(revoked == 200, "the owner revokes the iPhone")
        await model.sync()
        expect(model.connection == nil && FakeKeychain.shared.count == 0, "the app forgets the server and removes the token from the Keychain")
        expect(model.problem == "This iPhone is no longer connected to Olna. Scan a new code to connect again.", "and says what happened", "\(String(describing: model.problem))")

        print("9. Pairing again, with the app in the background")
        seen = newest(await deliveries())
        UIApplication.shared.applicationState = .background
        let (_, again) = await call("POST", "/api/pairing", body: [:])
        let historyBefore9 = health.historyServed
        await model.pair(PairingLink(text: again["link"] as? String ?? "")!)
        while model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        await health.deliverInBackground()
        while model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        rows = await values()
        expect(model.problem == nil && number(rows, dayA, "steps") == 2400 && health.historyServed == historyBefore9, "in the background only what is new is sent, also when Apple Health wakes the app: it gets its answer without waiting for the history", "history \(health.historyServed - historyBefore9)")
        expect(!model.hasRecentHistory && model.historyReach != nil, "until the last weeks of every kind are on the server, the app does not call itself up to date", "\(String(describing: model.historyReach))")
        // By the thirtieth delivery only the HRV readings are left, several of them on their way at
        // once. One is refused for good while newer and older ones are stored: the sync stops, and
        // the next one has to go back for the part that is missing.
        Refusals.refuse(30, with: 500)
        await model.sync(.backgroundProcessing)
        expect(Refusals.given == 1 && model.problem == "Refused by the check.", "a delivery the server refuses ends the sync and says why", "\(Refusals.given) \(String(describing: model.problem))")
        // The server is then too busy for a while: six rounds of three deliveries, where the app
        // gives up after five tries when nobody says when to come back.
        // iOS starts the processing task while Health has woken the app for new data. The task
        // waits for that sync, which sends the history for it.
        Refusals.busy(for: 18)
        let woken = Task { await model.sync(.observer) }
        while !model.isSyncing { await Task.yield() }
        await model.sync(.backgroundProcessing)
        expect(!model.isSyncing && model.history == 1, "a processing task that starts during another sync waits for it, and the history is sent", "syncing \(model.isSyncing), history \(model.history)")
        await woken.value
        expect(Refusals.given >= 18 && model.problem == nil, "a busy server that says when to come back is asked again until it has time", "\(Refusals.given) \(String(describing: model.problem))")
        UIApplication.shared.applicationState = .active
        rows = await values()
        expect(health.historyServed > historyBefore9, "the history is sent in a background processing task")
        // Two samples and the cycle entry were removed from Health in the meantime, and none comes
        // back: one was added and three are gone, so one fewer is read than the first time.
        let cycleAfter9 = await logged("menstrual_cycle")
        expect(model.problem == nil && health.historyServed - historyBefore9 >= individual - 2 && cycleAfter9.isEmpty, "the full history is sent again", "served \(health.served)")
        expect(number(rows, dayA, "steps") == 2400 && number(rows, dayA, "sleep_min") == 450 && number(rows, dayA, "weight") == 78.0, "and the server's numbers are unchanged: resending never double counts", "\(String(describing: rows[a]))")
        runs = await deliveries(after: seen)
        got = arrived(runs)
        expect((got["hrv"] ?? 0) >= 12_000 && got["heart_rate"] == 2 && runs.allSatisfy { size($0) <= 500 }, "all of it arrives, the refused part too, and in the background a request carries at most 500 records", "\(runs.map(size)) \(got)")

        print("10. iOS runs out of background time during a sync")
        expect(UIApplication.shared.openTasks.isEmpty, "no background time is held between syncs", "\(UIApplication.shared.openTasks)")
        quantity(.bodyMass, 77.4, at(dayA, 9))
        let running = Task { await model.sync() }
        while !model.isSyncing { await Task.yield() }
        expect(UIApplication.shared.openTasks.count == 1, "a sync asks iOS for time to finish in the background", "\(UIApplication.shared.openTasks)")
        UIApplication.shared.expireBackgroundTasks()
        expect(model.isSyncing && UIApplication.shared.openTasks.isEmpty, "when that time is up the app gives it back, so iOS suspends it instead of ending it", "syncing \(model.isSyncing), open \(UIApplication.shared.openTasks)")
        await running.value
        rows = await values()
        expect(model.problem == nil && number(rows, dayA, "weight") == 77.4, "the sync still finishes once the app runs again", "\(String(describing: model.problem)) \(String(describing: rows[a]))")

        print("10b. The server is away for a moment, as during a deploy")
        model.retryPauses = [0.3, 0.3, 0.3]
        quantity(.bodyMass, 77.2, at(dayA, 10))
        // The proxy in front answers twice that the server is not there: 502, then 503 with the
        // server's own request to wait a second.
        Outage.answer([502, 503], retryAfter: "1")
        await model.sync()
        expect(model.problem == nil && model.connection != nil && model.unreachableSince != nil, "a 502 is not shown as a problem, and the pairing stays", "\(String(describing: model.problem))")
        for _ in 0..<100 where model.unreachableSince != nil || model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        let back = Date()
        rows = await values()
        let refused = Outage.times
        expect(refused.count == 2 && model.problem == nil && model.unreachableSince == nil && number(rows, dayA, "weight") == 77.2, "nobody has to ask: the app tries again by itself, and what it kept arrives", "\(refused.count) \(String(describing: model.problem)) \(String(describing: rows[a]))")
        expect(refused.count == 2 && refused[1].timeIntervalSince(refused[0]) >= 0.3 && back.timeIntervalSince(refused[1]) >= 1, "it pauses before each try, and as long as the server asked", "\(refused) \(back)")

        print("10c. The server is away for longer")
        model.patience = 0.5
        quantity(.bodyMass, 77.0, at(dayA, 11))
        Outage.answer(Array(repeating: 504, count: 50))
        await model.sync()
        expect(model.problem == nil, "at first nothing is shown")
        try? await Task.sleep(nanoseconds: 2_500_000_000)
        expect(Outage.times.count == 4 && !model.isSyncing, "it tries again three times, then leaves it to the usual wake-ups: no stream of requests", "\(Outage.times.count)")
        expect(model.connection != nil && (model.problem ?? "").contains("No answer since"), "once the server has been away for longer, the app says so, calmly", "\(String(describing: model.problem))")
        Outage.answer([])
        await model.sync()
        rows = await values()
        expect(model.problem == nil && model.unreachableSince == nil && number(rows, dayA, "weight") == 77.0, "the first sync after the server is back sends what was kept", "\(String(describing: model.problem)) \(String(describing: rows[a]))")
        model.retryPauses = [30, 120, 600]
        model.patience = 15 * 60

        print("11. What the app makes of a workout")
        let health11 = HealthReader()
        let found11: [Session] = (try? await health11.history(.workouts, endingBy: nil, limit: 10))?.batch.workouts ?? []
        let sessions11 = found11.sorted { (a: Session, b: Session) in a.start > b.start }
        let run11 = sessions11.first
        let numbers11: [Double?] = [run11?.energy_kcal, run11?.distance_m, run11?.avg_hr, run11?.max_hr]
        let expected11: [Double?] = [412, 7100, 151, 174]
        expect(sessions11.count == 2 && run11?.type == "Running" && numbers11 == expected11, "a workout carries the energy, distance and heart rate Health worked out for it", "\(String(describing: run11))")
        expect(UUID(uuidString: run11?.id ?? "") != nil && run11?.app == "com.apple.health.3A1B" && run11?.device?.model == "Watch7,1", "and its id in Health, the app and the device", "\(String(describing: run11))")
        expect(sessions11.last?.energy_kcal == nil && sessions11.last?.avg_hr == nil, "what Health does not have is left out")

        print("12. Disconnecting in the app")
        model.disconnect()
        expect(model.connection == nil && FakeKeychain.shared.count == 0 && !model.hasSentData, "the app forgets the server at once, without waiting for an answer to its goodbye")
        expect(model.history == 0 && model.sent == 0, "and counts from nothing for the next one", "\(model.history), \(model.sent) sent")
        var listed = 1
        for _ in 0..<60 where listed > 0 {
            try? await Task.sleep(nanoseconds: 50_000_000)
            let (_, now) = await call("GET", "/api/status")
            listed = (now["tokens"] as? [[String: Any]] ?? []).filter { $0["scope"] as? String == "write" }.count
        }
        expect(listed == 0, "and the server no longer lists this iPhone", "\(listed) still listed")

        print(failures == 0 ? "\nALL CHECKS PASSED" : "\n\(failures) CHECK(S) FAILED")
        exit(failures == 0 ? 0 : 1)
    }
}

/// Stands in for a proxy whose server is away, as during a deploy: answers sends with the given
/// statuses, one per request, and lets them through to the server again after that.
final class Outage: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var statuses: [Int] = []
    nonisolated(unsafe) private static var wait: String?
    nonisolated(unsafe) private static var refused: [Date] = []
    /// When each refusal was given.
    static var times: [Date] { lock.withLock { refused } }

    static func answer(_ list: [Int], retryAfter: String? = nil) { lock.withLock { statuses = list; wait = retryAfter; refused = [] } }

    // Asked more than once about one request on Linux, so nothing is counted here.
    override class func canInit(with request: URLRequest) -> Bool {
        guard request.url?.path.hasSuffix("/ingest") == true else { return false }
        return lock.withLock { !statuses.isEmpty }
    }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let (status, wait) = Outage.lock.withLock { () -> (Int, String?) in
            Outage.refused.append(Date())
            return (Outage.statuses.isEmpty ? 502 : Outage.statuses.removeFirst(), Outage.wait)
        }
        var headers = ["Content-Type": "text/html"]
        if status == 503, let wait { headers["Retry-After"] = wait }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("<html><body>Application failed to respond</body></html>".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
