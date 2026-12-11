// Geo and ISP lookup from MaxMind GeoLite2 files (release plan v0.3).
// The files need a free MaxMind account; without them every geo field is empty.
import fs from 'node:fs';
import maxmind from 'maxmind';

const EMPTY = { country: null, region: null, city: null, isp: null, asn: null };

/**
 * @param {{cityPath?:string, asnPath?:string, log?:Console}} paths
 * @returns {Promise<{lookup:(ip:string|null)=>object, loaded:{city:boolean, asn:boolean}}>}
 */
export async function openGeo({ cityPath, asnPath, log = console } = {}) {
  const open = async (p, label) => {
    if (!p) return null;
    if (!fs.existsSync(p)) {
      log.warn(`[geo] ${label} file not found: ${p} — geo fields stay empty`);
      return null;
    }
    return maxmind.open(p);
  };
  const city = await open(cityPath, 'GeoLite2-City');
  const asn = await open(asnPath, 'GeoLite2-ASN');
  return {
    loaded: { city: Boolean(city), asn: Boolean(asn) },
    lookup(ip) {
      if (!ip) return { ...EMPTY };
      const out = { ...EMPTY };
      try {
        const c = city?.get(ip);
        if (c) {
          out.country = c.country?.iso_code ?? null;
          out.region = c.subdivisions?.[0]?.names?.en ?? null;
          out.city = c.city?.names?.en ?? null;
        }
        const a = asn?.get(ip);
        if (a) {
          out.isp = a.autonomous_system_organization ?? null;
          out.asn = a.autonomous_system_number ?? null;
        }
      } catch {
        /* invalid address: leave empty */
      }
      return out;
    },
  };
}

/** No lookups at all (tests, or no database files). */
export const noGeo = { loaded: { city: false, asn: false }, lookup: () => ({ ...EMPTY }) };
