// The master key entry on macOS: the item keytar keeps in the login keychain
// (node_modules/keytar/src/keytar_mac.cc), read with the SecItem calls and no
// data protection keychain, so the query reaches the file-based keychains.
// The first read from a new binary shows the "Always Allow" prompt of the OS.
// In a session that cannot show it the read fails, and the store reports
// Unavailable (daemon.md Q7).
#include "nodetool/secrets/master_key.h"

#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>

namespace nodetool::secrets {
namespace {

// Owns one Core Foundation reference and releases it.
template<class T> struct CfHolder {
    T value = nullptr;
    explicit CfHolder(T v = nullptr) : value(v) {}
    ~CfHolder() {
        if (value != nullptr) CFRelease(value);
    }
    CfHolder(const CfHolder&) = delete;
    CfHolder& operator=(const CfHolder&) = delete;
};

CFStringRef makeString(std::string_view text) {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 text as bytes
    return CFStringCreateWithBytes(kCFAllocatorDefault, reinterpret_cast<const UInt8*>(text.data()),
                                   static_cast<CFIndex>(text.size()), kCFStringEncodingUTF8, 0U);
}

// The query that names the entry: class, service and account, as keytar's FindPassword.
CFMutableDictionaryRef makeQuery(CFStringRef service, CFStringRef account) {
    CFMutableDictionaryRef query =
        CFDictionaryCreateMutable(kCFAllocatorDefault, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFDictionaryAddValue(query, kSecClass, kSecClassGenericPassword);
    CFDictionaryAddValue(query, kSecAttrService, service);
    CFDictionaryAddValue(query, kSecAttrAccount, account);
    return query;
}

std::string describe(OSStatus status) {
    const CfHolder<CFStringRef> text(SecCopyErrorMessageString(status, nullptr));
    std::string out = "OSStatus " + std::to_string(status);
    if (text.value == nullptr) return out;
    std::string buffer(static_cast<std::size_t>(CFStringGetMaximumSizeForEncoding(CFStringGetLength(text.value), kCFStringEncodingUTF8)) + 1, '\0');
    if (CFStringGetCString(text.value, buffer.data(), static_cast<CFIndex>(buffer.size()), kCFStringEncodingUTF8) != 0U) {
        out += ": ";
        out += buffer.c_str();
    }
    return out;
}

// Thread-safe: no state, and the Security calls are thread-safe.
class LoginKeychainStore final : public MasterKeyStore {
public:
    MasterKeyRead read() override {
        const CfHolder<CFStringRef> service(makeString(kMasterKeyService));
        const CfHolder<CFStringRef> account(makeString(kMasterKeyAccount));
        const CfHolder<CFMutableDictionaryRef> query(makeQuery(service.value, account.value));
        CFDictionaryAddValue(query.value, kSecMatchLimit, kSecMatchLimitOne);
        CFDictionaryAddValue(query.value, kSecReturnData, kCFBooleanTrue);
        CfHolder<CFTypeRef> found;
        const OSStatus status = SecItemCopyMatching(query.value, &found.value);
        if (status == errSecItemNotFound) return {MasterKeyRead::Status::Absent, {}, {}};
        if (status != errSecSuccess || found.value == nullptr || CFGetTypeID(found.value) != CFDataGetTypeID()) {
            return {MasterKeyRead::Status::Unavailable, {}, describe(status)};
        }
        const auto* data = static_cast<CFDataRef>(found.value);
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): keytar stores the key as UTF-8 bytes
        return {MasterKeyRead::Status::Found,
                std::string(reinterpret_cast<const char*>(CFDataGetBytePtr(data)), static_cast<std::size_t>(CFDataGetLength(data))), {}};
    }

    Result<void> write(std::string_view key) override {
        const CfHolder<CFStringRef> service(makeString(kMasterKeyService));
        const CfHolder<CFStringRef> account(makeString(kMasterKeyAccount));
        const CfHolder<CFMutableDictionaryRef> item(makeQuery(service.value, account.value));
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 text as bytes
        const CfHolder<CFDataRef> value(CFDataCreate(kCFAllocatorDefault, reinterpret_cast<const UInt8*>(key.data()),
                                                     static_cast<CFIndex>(key.size())));
        CFDictionaryAddValue(item.value, kSecValueData, value.value);
        // keytar's SecKeychainAddGenericPassword labels the item with its service.
        CFDictionaryAddValue(item.value, kSecAttrLabel, service.value);
        const OSStatus status = SecItemAdd(item.value, nullptr);
        // An entry another process stored in the meantime is kept: the caller reads it back.
        if (status == errSecSuccess || status == errSecDuplicateItem) return {};
        return Error{Errc::Offline, describe(status), std::string(kMasterKeyUnavailable)};
    }
};

} // namespace

std::unique_ptr<MasterKeyStore> osMasterKeyStore() { return std::make_unique<LoginKeychainStore>(); }

} // namespace nodetool::secrets
