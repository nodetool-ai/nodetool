#include "nodetool/realtime/live_render.h"

#include <exception>

namespace nt::realtime {

bool populateRegistryFromShaderCatalog(std::string_view catalogJson, Registry& registry, std::string* error) {
    try {
        const auto catalog = Plan::parse(catalogJson);
        if (!catalog.is_object() || catalog.value("format", 0) != 1 || !catalog.contains("modules") ||
            !catalog["modules"].is_object()) {
            if (error) { *error = "Expected a format-1 shader catalog JSON object"; }
            return false;
        }
        for (auto it = catalog["modules"].begin(); it != catalog["modules"].end(); ++it) {
            const auto& mod = it.value();
            if (!mod.is_object()) { continue; }
            const auto kind = mod.value("kind", std::string());
            if (kind != "fragment" && kind != "compute") { continue; }
            ModuleDefinition def;
            if (mod.contains("io") && mod["io"].is_object()) {
                const auto& io = mod["io"];
                if (io.contains("inputs") && io["inputs"].is_object()) {
                    for (auto inIt = io["inputs"].begin(); inIt != io["inputs"].end(); ++inIt) {
                        const auto& inp = inIt.value();
                        TextureInput ti;
                        ti.colorSpace = inp.value("colorSpace", std::string("encoded-sdr"));
                        ti.alpha = inp.value("alpha", std::string("premultiplied"));
                        ti.optional = inp.value("optional", false);
                        if (inp.contains("format") && inp["format"].is_string()) {
                            ti.format = inp["format"].get<std::string>();
                        }
                        def.inputs.emplace(inIt.key(), std::move(ti));
                    }
                }
                if (io.contains("output") && io["output"].is_object()) {
                    def.outputAlpha = io["output"].value("alpha", std::string("premultiplied"));
                }
            }
            if (mod.contains("uniform") && mod["uniform"].is_object() && mod["uniform"].contains("fields") &&
                mod["uniform"]["fields"].is_array()) {
                def.uniforms = mod["uniform"]["fields"].size();
            }
            def.floatOutput = (kind == "fragment") || (mod.contains("working") && mod["working"].is_object());
            registry.modules.insert_or_assign(it.key(), std::move(def));
        }
        return true;
    } catch (const std::exception& e) {
        if (error) { *error = e.what(); }
        return false;
    }
}

} // namespace nt::realtime
