import type { Position } from 'geojson'
import type { Coordinates } from './ipAliases.ts'

type LatLng = [number, number]

// The offline EPSG:4326 map displays one world. Split a crossing at both
// edges and use the same signed longitude delta for the direction marker.
export function atlasRoute(a: Coordinates, b: Coordinates, fraction: number) {
  const start: LatLng = [a.latitude,a.longitude]
  const end: LatLng = [b.latitude,b.longitude]
  const dy = b.latitude-a.latitude
  let dx = b.longitude-a.longitude
  let segments: LatLng[][] = [[start,end]]
  if (Math.abs(dx)>180) {
    const edge = dx<0 ? 180 : -180
    dx += 2*edge
    if (dx===0) segments = [[start,[b.latitude,edge]]]
    else {
      const latitude = a.latitude+dy*(edge-a.longitude)/dx
      segments = []
      if (a.longitude!==edge) segments.push([start,[latitude,edge]])
      if (b.longitude!==-edge) segments.push([[latitude,-edge],end])
    }
  }
  const lng = a.longitude+dx*fraction
  const arrow: LatLng = [a.latitude+dy*fraction,lng>180 ? lng-360 : lng< -180 ? lng+360 : lng]
  return { segments,arrow,angle:Math.atan2(-dy,dx) }
}

// world-atlas stitches the two sides of the dateline at ±180°. Leaflet draws
// those edges across the entire map. Restore the two halves of a crossing ring.
export function atlasPolygons(polygon: Position[][]): Position[][][] {
  const ring = polygon[0]
  if (!ring || polygon.length !== 1) return [polygon]
  const jumps = ring.flatMap(([x], i) => i && Math.abs(x! - ring[i - 1]![0]!) > 180 ? [i] : [])
  if (jumps.length !== 2) return [polygon]
  const [a, b] = jumps as [number, number]
  const seam = (i: number) => Math.abs(ring[i]![0]!) === 180 ? ring[i]! : ring[i - 1]!
  function close(points: Position[], start: number, end: number) {
    const edge = Math.sign(points[0]![0]!) * 180
    const first = [edge, seam(start)[1]!]
    return [[first, ...points, [edge, seam(end)[1]!], first]]
  }
  return [close(ring.slice(a, b), a, b), close([...ring.slice(b), ...ring.slice(1, a)], b, a)]
}
