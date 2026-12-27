#include "app/EditRegistry.h"
#include "documentservice/CommandCatalogue.h"
#include "edit/ChannelEdits.h"

namespace {
const bool registered = [] {
    using namespace nt;
    using namespace documentservice::commands;
    for (const auto operation : {Operation::AutomationMode, Operation::AutomationPass}) {
        const auto& contract = *contractFor(operation);
        const auto name = contract.name.toString();
        app::registerEdit(name, [name, contract](const schema::Root& root, const QJsonObject& payload) {
            // Legacy requests share this handler and must also supply a valid pass.
            if (!canonicalCall(contract, payload)) { return app::EditResult{}; }
            return edit::channel::editMixer(name, root, payload);
        });
    }
    return true;
}();
}
