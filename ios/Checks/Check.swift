// Runs the iPhone app's pairing and sync code against a real Vitals server.
// Apple Health, the Keychain and UIKit are in-memory stand-ins; everything else is the app's own code.
//
// usage: check <server url> <owner key>
import Foundation
import HealthKit
import Security
import UIKit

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
        base = CommandLine.arguments[1]
        let ownerKey = CommandLine.arguments[2]
        let health = FakeHealth.shared
        let model = AppModel.shared

        print("Time zone of this run: \(TimeZone.current.identifier)")
        print("1. Reading what a person scans or types")
        let scanned = PairingLink(text: " vitals://pair?s=https%3A%2F%2Fvitals.tail1a2b3.ts.net&c=ABCD2345\n")
        expect(scanned?.server.absoluteString == "https://vitals.tail1a2b3.ts.net" && scanned?.code == "ABCD2345", "a scanned code gives server and code")
        let typedLan = PairingLink(server: "192.168.1.20:4319/", code: "abcd-2345")
        expect(typedLan?.server.absoluteString == "http://192.168.1.20:4319" && typedLan?.code == "ABCD2345", "a typed home-network address becomes http, the code is tidied", "\(String(describing: typedLan))")
        expect(PairingLink(server: "vitals.example.com", code: "ABCD 2345")?.server.absoluteString == "https://vitals.example.com", "a typed public address becomes https")
        expect(PairingLink(server: "mac-mini.local:4319", code: "x")?.server.scheme == "http", "a .local name becomes http")
        expect(PairingLink(text: "https://example.com/?s=x&c=y") == nil && PairingLink(text: "vitals://pair?s=x") == nil && PairingLink(server: "", code: "x") == nil, "anything else is refused")

        print("2. Pairing that cannot work")
        await model.pair(PairingLink(server: base, code: "WRNG2345")!)
        expect(model.connection == nil && model.problem == "This pairing code is wrong or has expired.", "a wrong code shows the server's explanation", "\(String(describing: model.problem))")
        await model.pair(PairingLink(server: "http://127.0.0.1:9", code: "ABCD2345")!)
        expect(model.connection == nil && (model.problem ?? "").contains("cannot be reached"), "an unreachable server says so", "\(String(describing: model.problem))")
        expect(health.authorizations == 0 && FakeKeychain.shared.count == 0, "nothing was read from Health or stored before pairing succeeded")

        // What Apple Health holds. dayA is yesterday, dayB the day before.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let dayA = calendar.date(byAdding: .day, value: -1, to: calendar.startOfDay(for: Date()))!
        let dayB = calendar.date(byAdding: .day, value: -1, to: dayA)!
        func at(_ day: Date, _ hour: Int, _ minute: Int = 0) -> Date { calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day)! }
        func quantity(_ id: HKQuantityTypeIdentifier, _ value: Double, _ start: Date, _ end: Date? = nil, zone: String? = nil, source: HKSourceRevision = watchSource) {
            health.add(HKQuantitySample(type: HKQuantityType(id), quantity: HKQuantity(unit: .count(), doubleValue: value), start: start, end: end ?? start, metadata: zone.map { [HKMetadataKeyTimeZone: $0] }, source: source))
        }
        func sleep(_ stage: Int, _ start: Date, _ end: Date) { health.add(HKCategorySample(type: HKCategoryType(.sleepAnalysis), value: stage, start: start, end: end)) }

        quantity(.stepCount, 900, at(dayA, 8, 10), at(dayA, 8, 20))
        quantity(.stepCount, 300, at(dayA, 8, 40), at(dayA, 8, 50), source: iPhoneSource)
        quantity(.stepCount, 800, at(dayA, 9, 15), at(dayA, 9, 25))
        quantity(.stepCount, 6100, at(dayB, 12, 0), at(dayB, 12, 50))
        quantity(.appleExerciseTime, 22, at(dayA, 8, 5), at(dayA, 8, 27))
        quantity(.restingHeartRate, 52, at(dayA, 7))
        quantity(.vo2Max, 46.2, at(dayB, 18))
        quantity(.bodyMass, 78.0, at(dayA, 7), source: HKSourceRevision(source: "Withings", productType: nil))
        // Weighed in Los Angeles at a moment that is already dayA here but still dayB over there.
        let abroad = at(dayA, 6, 30)
        quantity(.bodyMass, 78.4, abroad, zone: "America/Los_Angeles", source: HKSourceRevision(source: "Withings", productType: nil))
        quantity(.bodyFatPercentage, 0.175, at(dayA, 7))
        quantity(.waistCircumference, 84.5, at(dayA, 7), source: HKSourceRevision(source: "Zepp", productType: "Watch6,2"))
        // Enough heart rate variability readings to need three pages of 5000.
        var hrvByDay: [String: [Double]] = [:]
        for i in 0..<12_000 {
            let when = at(dayA, 12).addingTimeInterval(-Double(i) * 200)
            let value = 40 + Double(i % 20)
            quantity(.heartRateVariabilitySDNN, value, when)
            hrvByDay[day(when), default: []].append(value)
        }
        sleep(3, at(dayB, 23), at(dayA, 2))
        sleep(4, at(dayA, 2), at(dayA, 3))
        sleep(2, at(dayA, 3), at(dayA, 3, 10))
        sleep(5, at(dayA, 3, 10), at(dayA, 6, 40))
        health.add(HKWorkout(activityType: .traditionalStrengthTraining, start: at(dayB, 17), end: at(dayB, 17, 45)))
        health.add(HKWorkout(activityType: .running, start: at(dayA, 7), end: at(dayA, 7, 30)))
        let individual = 12_000 + 1 + 1 + 2 + 1 + 1 + 4 + 2

        print("3. Pairing with the code the server shows")
        let (loginStatus, _) = await call("POST", "/api/login", body: ["key": ownerKey])
        expect(loginStatus == 200, "the owner signs in")
        let (_, pairing) = await call("POST", "/api/pairing", body: [:])
        let link = PairingLink(text: pairing["link"] as? String ?? "")
        expect(link != nil, "the app understands the server's pairing link", "\(pairing)")
        await model.pair(link!)
        while model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        expect(model.problem == nil, "no problem reported", "\(String(describing: model.problem))")
        expect(model.connection?.token.hasPrefix("vt_w_") == true, "the phone holds a write-only token")
        expect(FakeKeychain.shared.count == 1 && FakeKeychain.shared.accessibility == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, "the connection is in the Keychain, readable after first unlock, this device only")
        expect(ConnectionStore.load() == (model.connection), "the stored connection reads back identically")
        expect(model.hasSentData && model.lastSync != nil, "the app reports that data was sent")
        expect(health.served == individual, "every individual sample was read exactly once", "served \(health.served), expected \(individual)")
        expect(health.observerCount == 10 && health.backgroundDeliveryTypes.count == 10, "background delivery is on for all 10 data types", "\(health.observerCount) observers, \(health.backgroundDeliveryTypes.count) types")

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
        expect(hrvByDay.count >= 28 && hrvWrong.isEmpty, "all 12,000 HRV readings arrived: the daily average is right on each of \(hrvByDay.count) days", "wrong: \(hrvWrong.keys.sorted())")
        let (_, sessions) = await call("GET", "/api/workouts?days=5", bearer: read)
        let workouts = (sessions["workouts"] as? [[String: Any]] ?? []).map { "\($0["day"] ?? "") \($0["type"] ?? "") \($0["minutes"] ?? "") \(($0["strength"] as? NSNumber)?.boolValue == true ? "strength" : "-")" }
        expect(workouts == ["\(b) Traditional Strength Training 45 strength", "\(a) Running 30 -"], "workouts, with the strength session recognised", "\(workouts)")
        let (briefingStatus, briefing) = await call("GET", "/api/briefing", bearer: read)
        expect(briefingStatus == 200 && (briefing["text"] as? String ?? "").contains("Longevity briefing"), "an agent can read a briefing built from this data")

        print("5. Syncing again sends nothing twice")
        await model.sync()
        expect(health.served == individual, "no sample was read a second time", "served \(health.served)")
        rows = await values()
        expect(number(rows, dayA, "steps") == 2000 && number(rows, dayA, "sleep_min") == 450, "the totals on the server did not change")

        print("6. New data while the app is in the background")
        quantity(.bodyMass, 77.6, at(dayA, 8))
        quantity(.stepCount, 400, at(dayA, 10), at(dayA, 10, 10))
        await health.deliverInBackground()
        while model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        rows = await values()
        expect(health.served == individual + 1, "only the new weigh-in was read", "served \(health.served)")
        expect(number(rows, dayA, "weight") == 77.6 && number(rows, dayA, "steps") == 2400, "the server has the new weight and step total", "\(String(describing: rows[a]))")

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
        expect(model.problem == "This iPhone was disconnected on the server. Pair it again.", "and says what happened", "\(String(describing: model.problem))")

        print("9. Pairing again")
        let (_, again) = await call("POST", "/api/pairing", body: [:])
        await model.pair(PairingLink(text: again["link"] as? String ?? "")!)
        while model.isSyncing { try? await Task.sleep(nanoseconds: 50_000_000) }
        rows = await values()
        expect(model.problem == nil && health.served == 2 * individual + 2, "the full history is sent again", "served \(health.served)")
        expect(number(rows, dayA, "steps") == 2400 && number(rows, dayA, "sleep_min") == 450 && number(rows, dayA, "weight") == 77.6, "and the server's numbers are unchanged: resending never double counts")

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

        print(failures == 0 ? "\nALL CHECKS PASSED" : "\n\(failures) CHECK(S) FAILED")
        exit(failures == 0 ? 0 : 1)
    }
}
