import { memo } from "react";
import { LinkIcon } from "@nodetool-ai/ui/icons";
import "./ConnectedBadge.css";

/** Shown next to a property input that has an incoming edge. */
const ConnectedBadge: React.FC = () => (
  <div className="connected-badge nt-web-connected-badge-03b564-badge-styles">
    <LinkIcon />
  </div>
);

export default memo(ConnectedBadge);
