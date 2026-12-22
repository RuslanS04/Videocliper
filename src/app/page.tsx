import { App } from "@/components/app";
import { IS_DESKTOP } from "@/lib/server/env";
import { getSettings } from "@/lib/server/settings";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const settings = await getSettings();
  return <App initialSettings={settings} desktopMode={IS_DESKTOP} />;
}
