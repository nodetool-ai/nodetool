// FontPicker from the web. Text prefix matches package I's owns pattern.
pragma ComponentBehavior: Bound
import QtQuick
import NodeTool.Timeline

InspectorSelect {
    id: root
    readonly property var bundledFamilies: ["Inter", "Space Grotesk", "Bebas Neue", "Playfair Display", "Lora", "JetBrains Mono"]
    property var installedFamilies: null
    grow: true
    onVisibleChanged: {
        if (visible && installedFamilies === null) {
            installedFamilies = Qt.fontFamilies();
        }
    }
    Component.onCompleted: {
        if (visible && installedFamilies === null) {
            installedFamilies = Qt.fontFamilies();
        }
    }
    readonly property var baseCatalog: {
        const listed = [
            {
                value: "",
                label: "Default (Inter)"
            }
        ];
        const known = {};
        for (const name of bundledFamilies) {
            listed.push({
                value: name,
                label: name + " · portable"
            });
            known[name] = true;
        }
        if (installedFamilies !== null) {
            for (const name of installedFamilies) {
                if (!known[name]) {
                    listed.push({
                        value: name,
                        label: name
                    });
                    known[name] = true;
                }
            }
        }
        return {
            options: listed,
            known: known
        };
    }
    // Observe options so selection updates when the computed model arrives after value.
    currentIndex: options.findIndex(option => option.value === value)
    // A model reset can overwrite currentIndex after its options binding has run.
    onCountChanged: Qt.callLater(() => {
        root.currentIndex = Qt.binding(() => root.options.findIndex(option => option.value === root.value));
    })
    options: {
        if (!value || baseCatalog.known[value]) {
            return baseCatalog.options;
        }
        return baseCatalog.options.concat([
            {
                value,
                label: value + " · not installed"
            }
        ]);
    }
}
