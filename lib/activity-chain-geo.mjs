// Open-source geocoding (built-in Wuxi Xishan / Chongqing / Nanjing landmarks + Photon) and road routing.

export const KNOWN_PLACES = [
  // Wuxi Xishan core landmarks (default primary city)
  { keys: ["无锡东站", "东站", "wuxi east"], name: "无锡东站", lng: 120.4602, lat: 31.5924 },
  { keys: ["荟聚", "宜家", "livat", "ikea"], name: "无锡荟聚中心（宜家）", lng: 120.3885, lat: 31.5922 },
  { keys: ["东亭", "dongting"], name: "无锡东亭", lng: 120.3624, lat: 31.5882 },
  { keys: ["锡山区政府", "区政府"], name: "锡山区政府", lng: 120.3578, lat: 31.5889 },
  { keys: ["锡东新城", "xidong"], name: "锡东新城商务区", lng: 120.4352, lat: 31.5948 },
  { keys: ["映月湖", "映月湖公园", "yingyue"], name: "映月湖中央公园", lng: 120.4335, lat: 31.5912 },
  { keys: ["九里河", "九里河公园", "jiulihe"], name: "九里河湿地公园", lng: 120.4152, lat: 31.6075 },
  { keys: ["锡山经开区", "锡山经济技术开发区", "经开区"], name: "锡山经济技术开发区", lng: 120.3982, lat: 31.5764 },
  { keys: ["云林", "yunlin"], name: "无锡云林", lng: 120.3915, lat: 31.5945 },
  { keys: ["八佰伴", "八佰伴中心"], name: "锡山八佰伴中心", lng: 120.3648, lat: 31.5865 },
  { keys: ["查桥", "zhaqiao"], name: "无锡查桥", lng: 120.4312, lat: 31.5715 },
  { keys: ["安镇", "anzhen"], name: "无锡安镇", lng: 120.4525, lat: 31.5842 },
  { keys: ["锡山人民医院", "锡山医院"], name: "无锡市锡山人民医院", lng: 120.4435, lat: 31.5856 },
  { keys: ["东北塘", "dongbeitang"], name: "无锡东北塘", lng: 120.3615, lat: 31.6352 },
  { keys: ["鹅湖", "荡口", "荡口古镇"], name: "无锡鹅湖（荡口古镇）", lng: 120.5315, lat: 31.5295 },
  { keys: ["锡山", "锡山区"], name: "无锡锡山区", lng: 120.4080, lat: 31.5900 },
  // Wuxi greater urban landmarks
  { keys: ["无锡站", "火车站"], name: "无锡站", lng: 120.3052, lat: 31.5876 },
  { keys: ["三阳广场", "市中心"], name: "无锡三阳广场", lng: 120.2995, lat: 31.5745 },
  { keys: ["江南大学", "江大"], name: "江南大学", lng: 120.2725, lat: 31.4845 },
  { keys: ["硕放机场", "苏南硕放", "机场"], name: "无锡硕放国际机场", lng: 120.4294, lat: 31.4944 },
  // Chongqing landmarks (retained for backup scenario)
  { keys: ["解放碑", "jiefangbei"], name: "重庆解放碑", lng: 106.5772, lat: 29.5572 },
  { keys: ["朝天门", "chaotianmen"], name: "重庆朝天门", lng: 106.5875, lat: 29.5652 },
  { keys: ["江北嘴", "jiangbeizui"], name: "重庆江北嘴", lng: 106.5785, lat: 29.5745 },
  { keys: ["观音桥", "guanyinqiao"], name: "重庆观音桥", lng: 106.5306, lat: 29.5754 },
  { keys: ["两路口", "lianglukou"], name: "重庆两路口", lng: 106.5482, lat: 29.5528 },
  { keys: ["大坪", "daping"], name: "重庆大坪", lng: 106.5198, lat: 29.5408 },
  { keys: ["较场口", "jiaochangkou"], name: "重庆较场口", lng: 106.5734, lat: 29.5529 },
  { keys: ["南坪", "nanping"], name: "重庆南坪", lng: 106.5702, lat: 29.5262 },
  { keys: ["重庆北站", "北站"], name: "重庆北站", lng: 106.5504, lat: 29.6095 },
  { keys: ["渝中", "渝中半岛"], name: "重庆渝中半岛", lng: 106.5645, lat: 29.5582 },
  // Nanjing landmarks
  { keys: ["南京南站"], name: "南京南站", lng: 118.7978, lat: 31.9688 },
  { keys: ["软件谷", "软件大道"], name: "南京软件谷", lng: 118.7685, lat: 31.9768 },
  { keys: ["新街口"], name: "南京新街口", lng: 118.7841, lat: 32.0418 },
];

export const DEFAULT_XISHAN_STOPS = [
  { name: "锡山经开区（公司）", lng: 120.3982, lat: 31.5764 },
  { name: "荟聚中心（取件/商超）", lng: 120.3885, lat: 31.5922 },
  { name: "锡东新城（预约地点）", lng: 120.4352, lat: 31.5948 },
  { name: "东亭（商圈）", lng: 120.3624, lat: 31.5882 },
  { name: "无锡东站（枢纽）", lng: 120.4602, lat: 31.5924 },
];

// Backward-compatible alias
export const DEFAULT_CHONGQING_STOPS = DEFAULT_XISHAN_STOPS;

export function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b[1] - a[1]) * Math.PI) / 180;
  const dLng = ((b[0] - a[0]) * Math.PI) / 180;
  const lat1 = (a[1] * Math.PI) / 180;
  const lat2 = (b[1] * Math.PI) / 180;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function matchKnownPlace(query) {
  if (typeof query !== "string") return null;
  const clean = query.trim().toLowerCase();
  if (!clean) return null;
  const coordMatch = /(-?\d{2,3}\.\d{3,})\s*[,，\s]\s*(-?\d{1,2}\.\d{3,})/.exec(clean);
  if (coordMatch) {
    const lng = Number(coordMatch[1]);
    const lat = Number(coordMatch[2]);
    if (lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90) {
      return { name: query.trim(), lng, lat, source: "explicit" };
    }
  }
  for (const place of KNOWN_PLACES) {
    if (place.keys.some((k) => clean.includes(k))) {
      return { name: place.name, lng: place.lng, lat: place.lat, source: "builtin" };
    }
  }
  return null;
}

export async function geocodePlace(query, fallbackStop) {
  const known = matchKnownPlace(query);
  if (known) return known;

  const clean = typeof query === "string" ? query.trim() : "";
  const isAbstract =
    !clean ||
    /^(公司|家|家里|取件点|预约地点|目的地|学校|超市|医院|园区|起点|终点)$/.test(clean);
  if (!isAbstract) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(clean)}&lat=31.590&lon=120.408&limit=1`;
      const res = await fetch(url, {
        headers: { "User-Agent": "BeTrend/1.0" },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const feat = data?.features?.[0];
        const coords = feat?.geometry?.coordinates;
        if (Array.isArray(coords) && coords.length >= 2) {
          return {
            name: clean,
            lng: Number(coords[0]),
            lat: Number(coords[1]),
            source: "photon",
          };
        }
      }
    } catch {
      // Fall back gracefully
    }
  }

  return {
    name: clean || fallbackStop.name,
    lng: fallbackStop.lng,
    lat: fallbackStop.lat,
    source: "fallback",
  };
}

export async function fetchRoadRoute(waypoints) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    return { coordinates: waypoints ?? [], distanceKm: 0, durationMinutes: 0, source: "fallback" };
  }
  const coordStr = waypoints.map(([lng, lat]) => `${lng.toFixed(6)},${lat.toFixed(6)}`).join(";");
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=simplified&geometries=geojson`;
    const res = await fetch(url, {
      headers: { "User-Agent": "BeTrend/1.0" },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      const route = data?.routes?.[0];
      if (route?.geometry?.coordinates?.length >= 2) {
        return {
          coordinates: route.geometry.coordinates,
          distanceKm: Number((route.distance / 1000).toFixed(2)),
          durationMinutes: Math.max(3, Math.round((route.duration / 60) * 1.25)),
          source: "osrm",
        };
      }
    }
  } catch {
    // Fall back gracefully
  }

  let totalKm = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    totalKm += haversineKm(waypoints[i], waypoints[i + 1]) * 1.28;
  }
  return {
    coordinates: waypoints,
    distanceKm: Number(totalKm.toFixed(2)),
    durationMinutes: Math.max(4, Math.round((totalKm / 26) * 60)),
    source: "fallback",
  };
}
