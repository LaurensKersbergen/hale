// A stand-in for the Keychain calls the app makes: one in-memory item.
@_exported import Foundation
#if canImport(FoundationNetworking)
@_exported import FoundationNetworking
#endif
public typealias CFDictionary = [String: Any]
public typealias CFTypeRef = AnyObject
public typealias OSStatus = Int32
public let errSecSuccess: OSStatus = 0, errSecItemNotFound: OSStatus = -25300, errSecDuplicateItem: OSStatus = -25299
public let kSecClass = "class", kSecClassGenericPassword = "genp", kSecAttrService = "svce", kSecAttrAccount = "acct"
public let kSecReturnData = "r_Data", kSecMatchLimit = "m_Limit", kSecMatchLimitOne = "m_LimitOne", kSecValueData = "v_Data"
public let kSecAttrAccessible = "pdmn", kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly = "cku"
public final class FakeKeychain: @unchecked Sendable {
    public static let shared = FakeKeychain()
    let lock = NSLock()
    var items: [String: (Data, String?)] = [:]
    public var accessibility: String? { lock.withLock { items.values.first?.1 } }
    public var count: Int { lock.withLock { items.count } }
}
private func key(_ q: CFDictionary) -> String { "\(q[kSecClass] ?? "")|\(q[kSecAttrService] ?? "")|\(q[kSecAttrAccount] ?? "")" }
public func SecItemCopyMatching(_ query: CFDictionary, _ result: UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus {
    FakeKeychain.shared.lock.withLock {
        guard let item = FakeKeychain.shared.items[key(query)] else { return errSecItemNotFound }
        if query[kSecReturnData] as? Bool == true { result?.pointee = item.0 as AnyObject }
        return errSecSuccess
    }
}
public func SecItemAdd(_ attributes: CFDictionary, _ result: UnsafeMutablePointer<CFTypeRef?>?) -> OSStatus {
    FakeKeychain.shared.lock.withLock {
        guard FakeKeychain.shared.items[key(attributes)] == nil else { return errSecDuplicateItem }
        guard let data = attributes[kSecValueData] as? Data else { return -50 }
        FakeKeychain.shared.items[key(attributes)] = (data, attributes[kSecAttrAccessible] as? String)
        return errSecSuccess
    }
}
@discardableResult public func SecItemDelete(_ query: CFDictionary) -> OSStatus {
    FakeKeychain.shared.lock.withLock { FakeKeychain.shared.items.removeValue(forKey: key(query)) == nil ? errSecItemNotFound : errSecSuccess }
}
