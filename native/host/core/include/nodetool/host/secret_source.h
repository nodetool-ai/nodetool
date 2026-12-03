#pragma once

#include <optional>
#include <string>
#include <string_view>

namespace nodetool::host {

// Holds a key by name, such as OPENAI_API_KEY. Thread-safe. A read can block
// on the OS credential store, so the Host calls it on the Work lane only.
class SecretSource {
public:
    virtual ~SecretSource() = default;
    virtual std::optional<std::string> read(std::string_view name) = 0;
};

} // namespace nodetool::host
