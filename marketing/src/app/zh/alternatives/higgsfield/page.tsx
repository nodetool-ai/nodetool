import LocalizedPage, { localizedMetadata } from "@/components/localized/LocalizedPage";

export const metadata = localizedMetadata("zh", "/alternatives/higgsfield");

export default function Page() {
  return <LocalizedPage locale="zh" route="/alternatives/higgsfield" />;
}
