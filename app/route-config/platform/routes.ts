// This context's pages and endpoints. app/routes.ts spreads them in, so pull requests that add
// routes to different contexts never edit the same lines. Classify each one in ./web-routes.ts too.
import { type RouteConfig, route } from "@react-router/dev/routes";

export default [
  // How to run Spoonjoy on your own server, for anyone.
  route("self-host", "routes/self-host.tsx"),
  // "No Android app yet": the web works on an Android phone, and a list to hear when the app is out.
  route("android", "routes/android.tsx"),
  // The one "get Spoonjoy" link: the App Store, or /android on an Android phone.
  route("get", "routes/get.tsx"),
] satisfies RouteConfig;
