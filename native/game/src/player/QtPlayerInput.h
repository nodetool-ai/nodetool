#pragma once
#include "NativeGameTypes.h"
#include "player/PlayerInput.h"
#include <QKeySequence>
#include <Qt>
#include <algorithm>
#include <string>
#include <vector>

namespace nodetool::game::player {

inline std::vector<std::string> physicalNamesForQtKey(int key) {
  switch (key) {
  case Qt::Key_Return:
  case Qt::Key_Enter:
    return {"Return", "Enter"};
  case Qt::Key_Shift:
    return {"Shift", "ShiftLeft", "ShiftRight"};
  case Qt::Key_Control:
    return {"Control", "ControlLeft", "ControlRight"};
  case Qt::Key_Alt:
    return {"Alt", "AltLeft", "AltRight"};
  case Qt::Key_Meta:
    return {"Meta", "MetaLeft", "MetaRight"};
  case Qt::Key_Space:
    return {"Space"};
  case Qt::Key_Escape:
    return {"Escape", "Esc"};
  case Qt::Key_Tab:
    return {"Tab"};
  case Qt::Key_Backspace:
    return {"Backspace"};
  case Qt::Key_Left:
    return {"Left", "ArrowLeft"};
  case Qt::Key_Right:
    return {"Right", "ArrowRight"};
  case Qt::Key_Up:
    return {"Up", "ArrowUp"};
  case Qt::Key_Down:
    return {"Down", "ArrowDown"};
  default:
    break;
  }
  if (key >= Qt::Key_A && key <= Qt::Key_Z) {
    const std::string letter(1, static_cast<char>('A' + (key - Qt::Key_A)));
    return {letter, "Key" + letter};
  }
  if (key >= Qt::Key_0 && key <= Qt::Key_9) {
    const std::string digit(1, static_cast<char>('0' + (key - Qt::Key_0)));
    return {digit, "Digit" + digit};
  }
  const std::string name = QKeySequence(key).toString(QKeySequence::PortableText).toStdString();
  if (name.empty()) {
    return {};
  }
  if (name.size() == 1) {
    return {name, "Key" + name};
  }
  return {name};
}

inline std::string unquoteExtraValue(const std::string &raw) {
  if (raw.size() >= 2 && raw.front() == '"' && raw.back() == '"') {
    return raw.substr(1, raw.size() - 2);
  }
  return raw;
}

inline void applyViewportInput(InputState &state, const TickInput &value,
                               const std::vector<schema::NativeGameInputAction> &inputActions,
                               bool enableHostPauseKey) {
  const auto keyIt = value.extras.find("key");
  const auto mouseIt = value.extras.find("mouse");
  const auto pressedIt = value.extras.find("pressed");
  const bool pressed = pressedIt != value.extras.end() && pressedIt->second.raw == "true";

  auto appendUnique = [](std::vector<std::string> &target, const std::string &id) {
    if (!id.empty() && std::ranges::find(target, id) == target.end()) {
      target.push_back(id);
    }
  };

  if (keyIt != value.extras.end()) {
    int key = 0;
    try {
      key = std::stoi(keyIt->second.raw);
    } catch (...) {
      return;
    }
    if (enableHostPauseKey && key == Qt::Key_P && pressed) {
      togglePause(state);
      return;
    }
    std::vector<std::string> actions;
    if (key == Qt::Key_A || key == Qt::Key_Left) {
      appendUnique(actions, "left");
    } else if (key == Qt::Key_D || key == Qt::Key_Right) {
      appendUnique(actions, "right");
    } else if (key == Qt::Key_W || key == Qt::Key_Up) {
      appendUnique(actions, "forward");
    } else if (key == Qt::Key_S || key == Qt::Key_Down) {
      appendUnique(actions, "backward");
    } else if (key == Qt::Key_Space) {
      appendUnique(actions, "jump");
    }
    const auto names = physicalNamesForQtKey(key);
    for (const auto &binding : inputActions) {
      for (const auto &physical : binding.bindings) {
        if (std::ranges::find(names, physical) != names.end()) {
          appendUnique(actions, binding.id);
          break;
        }
      }
    }
    if (!actions.empty()) {
      setPhysicalActions(state, actions, pressed);
    }
  } else if (mouseIt != value.extras.end()) {
    const auto mouseName = unquoteExtraValue(mouseIt->second.raw);
    std::vector<std::string> actions;
    for (const auto &binding : inputActions) {
      for (const auto &physical : binding.bindings) {
        if (physical == mouseName) {
          appendUnique(actions, binding.id);
          break;
        }
      }
    }
    if (!actions.empty()) {
      setPhysicalActions(state, actions, pressed);
    }
  } else if (value.look.has_value()) {
    addLookTyped(state, value.look->x, value.look->y);
  } else if (!value.actions.empty()) {
    setActionValuesTyped(state, value.actions);
  }
}

} // namespace nodetool::game::player
