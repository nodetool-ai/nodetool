#pragma once

#include <optional>
#include <string>
#include <string_view>

#ifndef NODETOOL_SECRET_SOURCE_DEFINED
#define NODETOOL_SECRET_SOURCE_DEFINED
namespace nodetool {

// Holds a key by name, such as OPENAI_API_KEY. Thread-safe. A read can block
// on the OS credential store, so providers call it on the Work lane only.
class SecretSource {
public:
    virtual ~SecretSource() = default;
    virtual std::optional<std::string> read(std::string_view name) = 0;
};

} // namespace nodetool
#endif
