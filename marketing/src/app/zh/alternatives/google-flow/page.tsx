import LocalizedPage, { localizedMetadata } from "@/components/localized/LocalizedPage";

export const metadata = localizedMetadata("zh", "/alternatives/google-flow");

export default function Page() {
  return <LocalizedPage locale="zh" route="/alternatives/google-flow" />;
}
