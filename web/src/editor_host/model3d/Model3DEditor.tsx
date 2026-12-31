import {
  Model3DEditor,
  type Model3DEditorProps
} from "@nodetool-ai/model3d-editor";
import { model3DControls } from "./Model3DControls";
import { useWebEditorHost } from "../webEditorHost";

export default function WebModel3DEditor(
  props: Omit<Model3DEditorProps, "host" | "slots">
) {
  const host = useWebEditorHost();
  return <Model3DEditor {...props} host={host} slots={model3DControls} />;
}
