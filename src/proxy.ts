import { NextResponse, type NextRequest } from "next/server";

/**
 * Protects the desktop app's local server: only the app window, which holds the per-launch token,
 * may call it. This blocks other websites and DNS-rebinding attempts. No-op in web mode.
 */
export function proxy(request: NextRequest) {
  const token = process.env.KESIT_TOKEN;
  if (!token) return NextResponse.next();
  const host = request.headers.get("host") ?? "";
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return new NextResponse("Forbidden", { status: 403 });
  if (request.nextUrl.pathname === "/api/health") return NextResponse.next();
  const provided = request.cookies.get("kesit_token")?.value ?? request.headers.get("x-kesit-token");
  if (provided !== token) return new NextResponse("Forbidden", { status: 403 });
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|favicon.ico|api/local/upload).*)"],
};
