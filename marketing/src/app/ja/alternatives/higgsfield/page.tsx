import LocalizedPage, { localizedMetadata } from "@/components/localized/LocalizedPage";

export const metadata = localizedMetadata("ja", "/alternatives/higgsfield");

export default function Page() {
  return <LocalizedPage locale="ja" route="/alternatives/higgsfield" />;
}
