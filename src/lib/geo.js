/** Great-circle distance in metres. Same formula as the punch() SQL function. */
export function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000, toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export const GPS_TOLERANCE_MAX = 100;

/** Nearest office and whether the reading is inside it (radius + accuracy, capped at 100 m). */
export function nearestOffice(lat, lng, accuracy, offices) {
  let best = null;
  for (const o of offices.filter((o) => o.active !== false)) {
    const dist = haversine(lat, lng, Number(o.lat), Number(o.lng));
    if (!best || dist < best.distance) best = { office: o, distance: dist };
  }
  if (!best) return null;
  const tolerance = Math.min(Math.max(Number(accuracy) || 0, 0), GPS_TOLERANCE_MAX);
  return { ...best, distance: Math.round(best.distance), inside: best.distance <= Number(best.office.radius_m) + tolerance };
}

export function fmtDistance(m) { return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`; }

/**
 * Checks on a GPS reading before it is sent (the database repeats them in punch()).
 * Returns a sentence to show the employee, or null when the reading looks fine.
 *   * no accuracy figure, or 0: typical of fake-location apps, so refused
 */
export function gpsReadingProblem({ lat, lng, accuracy }) {
  if (lat == null || lng == null) return null;              // no location at all is handled elsewhere
  if (!(Number(accuracy) > 0)) return 'Your phone did not say how accurate the location is. Turn off any app that changes your location, switch on precise location, and try again.';
  return null;
}

/**
 * Speed needed to get from the last punch to this one, in km/h.
 * Both readings' accuracy (each capped at 100 m) is taken off the distance first,
 * so normal GPS wobble never counts as travel. Same formula as punch() in SQL.
 * prev / next: { lat, lng, accuracy, at } where `at` is a date-time.
 */
export function travel(prev, next) {
  const metres = haversine(prev.lat, prev.lng, next.lat, next.lng)
    - Math.min(Math.max(Number(prev.accuracy) || 0, 0), GPS_TOLERANCE_MAX)
    - Math.min(Math.max(Number(next.accuracy) || 0, 0), GPS_TOLERANCE_MAX);
  const km = Math.max(0, metres) / 1000;
  const hours = Math.max((new Date(next.at) - new Date(prev.at)) / 3600000, 1 / 3600);
  return { km, hours, kmph: km / hours };
}

/** True when the jump is more than 0.5 km and faster than the company's limit (200 km/h by default). */
export function isImpossibleTravel(prev, next, maxKmph = 200) {
  if (!prev || prev.lat == null || next.lat == null) return false;
  const t = travel(prev, next);
  return t.km > 0.5 && t.kmph > maxKmph;
}
