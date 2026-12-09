// VPN・データセンター(クラウド)の ASN の一覧。Web認証で「VPN の可能性」を推測するのに使う(request.cf.asn と照合する)
// 家庭・携帯の回線からは、ふつうこれらの ASN にはならない。ただし一覧は主なものだけなので、漏れも誤判定もある(推測として扱う)
// Tor は一覧ではなく、Cloudflare が付ける国コード T1 で判定する(web.js)
export const VPN_ASNS = new Set([
  // クラウド・ホスティング
  16509, 14618, // Amazon AWS
  396982, // Google Cloud
  8075, // Microsoft Azure
  31898, // Oracle Cloud
  14061, // DigitalOcean
  16276, // OVH
  24940, // Hetzner
  63949, // Akamai Linode
  20473, // Vultr (Choopa)
  51167, // Contabo
  60781, 28753, // Leaseweb
  12876, // Scaleway
  45102, // Alibaba Cloud
  132203, // Tencent Cloud
  47583, // Hostinger
  8560, // IONOS
  // VPN 事業者がよく使う回線
  9009, // M247
  60068, // Datacamp (CDN77)
  212238, // Datacamp
  207137, // PacketHub (NordVPN)
  136787, // Tefincom (NordVPN)
  62371, // Proton
  39351, // 31173 Services (Mullvad)
  13335, // Cloudflare (WARP)
]);
