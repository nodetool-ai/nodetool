import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentType,
  type ReactElement
} from "react";
import {
  assetIdFromRef,
  embedKindFromContentType,
  embedKindFromSrc,
  parseResourceEmbedSrc,
  type DocumentEmbedKind
} from "@nodetool-ai/protocol";
import { useHost } from "@nodetool-ai/editor-kit/host";
import {
  AudioPlayback,
  ResponsiveImage,
  VideoPlayer
} from "@nodetool-ai/editor-kit/media";
import { Caption } from "@nodetool-ai/ui";

export interface DocumentEmbedProps {
  readonly src: string;
  readonly alt: string;
}

export const EmbedContext = createContext<
  ComponentType<DocumentEmbedProps> | undefined
>(undefined);

function MediaEmbed({ src, alt }: DocumentEmbedProps): ReactElement {
  const { media } = useHost();
  const [kind, setKind] = useState<DocumentEmbedKind | null>(() =>
    embedKindFromSrc(src)
  );
  useEffect(() => {
    const id = src.startsWith("asset://") && assetIdFromRef(src);
    if (!id) {
      setKind(embedKindFromSrc(src));
      return;
    }
    const controller = new AbortController();
    void media
      .get(id, controller.signal)
      .then((asset) => {
        if (!controller.signal.aborted) {
          setKind(embedKindFromContentType(asset.content_type));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setKind(null);
        }
      });
    return () => controller.abort();
  }, [media, src]);
  if (kind === "audio") {
    return <AudioPlayback locator={src} />;
  }
  if (kind === "video") {
    return <VideoPlayer locator={src} />;
  }
  if (kind === "image") {
    return <ResponsiveImage locator={src} alt={alt} />;
  }
  return <Caption>{alt || src}</Caption>;
}

export default function DocumentEmbed(props: DocumentEmbedProps): ReactElement {
  const Embed = useContext(EmbedContext);
  if (Embed) {
    return <Embed {...props} />;
  }
  if (parseResourceEmbedSrc(props.src)) {
    return <Caption>{props.alt || props.src}</Caption>;
  }
  return <MediaEmbed key={props.src} {...props} />;
}
