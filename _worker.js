/** STREETFRAME Cloudflare Worker: same-origin proxy for Supabase Edge Functions. */
const SUPABASE_FUNCTIONS = "https://enfcganidowzghnmhhyl.supabase.co/functions/v1";
const SUPABASE_PUBLIC_KEY = "sb_publishable_qhER_6vnAy6CPR9LlS7nmA_9QNJqqzL";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ success: false, error: "Method not allowed" }), {
          status: 405,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
        });
      }
      const functionName = url.pathname.slice("/api/".length);
      if (!["get-gallery", "manage-orders"].includes(functionName)) {
        return new Response(JSON.stringify({ success: false, error: "Unknown API route" }), {
          status: 404,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
        });
      }
      const headers = new Headers({
        "Content-Type": request.headers.get("Content-Type") || "application/json",
        "Accept": "application/json",
        "apikey": SUPABASE_PUBLIC_KEY
      });
      const authorization = request.headers.get("Authorization");
      if (authorization) headers.set("Authorization", authorization);
      try {
        const upstream = await fetch(`${SUPABASE_FUNCTIONS}/${functionName}`, {
          method: "POST",
          headers,
          body: await request.arrayBuffer()
        });
        const responseHeaders = new Headers(upstream.headers);
        responseHeaders.set("Cache-Control", "no-store");
        responseHeaders.set("Access-Control-Allow-Origin", "*");
        responseHeaders.set("Content-Type", upstream.headers.get("Content-Type") || "application/json");
        return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
      } catch (error) {
        return new Response(JSON.stringify({ success: false, error: "Supabase request failed", detail: String(error) }), {
          status: 502,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
        });
      }
    }
    return env.ASSETS.fetch(request);
  }
};
