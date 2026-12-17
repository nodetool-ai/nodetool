import { translatedPostRoute } from "@/lib/translatedPost";

const route = translatedPostRoute("zh");

export const dynamicParams = false;
export const generateStaticParams = route.generateStaticParams;
export const generateMetadata = route.generateMetadata;
export default route.Page;
