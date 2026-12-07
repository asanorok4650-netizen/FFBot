// Gateway(Render)との連携

// Gatewayに一覧の取り直しを頼む(設定を変えた直後から反応するように。失敗しても、Gateway側が定期的に取り直す)
export async function pokeGateway(env) {
  if (!env.GATEWAY_HEALTH_URL || !env.GATEWAY_SECRET) return;
  try {
    await fetch(new URL("/refresh", env.GATEWAY_HEALTH_URL), {
      method: "POST",
      headers: { authorization: `Bearer ${env.GATEWAY_SECRET}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {}
}
