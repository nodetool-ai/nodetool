import { DropZone } from "../ui_primitives";
import "./Dropzone.css";

interface DropzoneProps {
  onDrop: (files: File[]) => void;
  children?: React.ReactNode;
}

const Dropzone: React.FC<DropzoneProps> = (props) => {
  return (
    <DropZone
      overlay
      className="dropzone asset-dropzone-root"
      onFilesDrop={props.onDrop}
      leaveDelayMs={50}
    >
      {/* Upload button moved into the toolbar; keep drag-and-drop active here */}
      {props.children}
    </DropZone>
  );
};

export default Dropzone;
