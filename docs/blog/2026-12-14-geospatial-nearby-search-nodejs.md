---
slug: geospatial-nearby-search-nodejs
title: "Nearby Search with Geospatial Data in Node.js"
description: "Store places with longitude and latitude in SSDiskDB, measure distances in m, km or miles, and find members within a radius, with accuracy and size notes."
keywords: ["geospatial search Node.js", "find nearby locations JavaScript", "geoadd geosearch", "distance between coordinates Node.js", "location database Node.js"]
tags: [data-structures, tutorial]
authors: [ssdiskdb]
date: 2026-12-14
---

"Stores near me", "drivers within 5 km", "distance to the venue": geospatial queries are common in small apps, and setting up a spatial database for a few hundred locations is overkill. SSDiskDB's geo sets store named coordinates and answer distance and radius queries.

<!-- truncate -->

## How it works {#how}

- `geoadd(key, [{ longitude, latitude, member }])` adds or updates members. Coordinates are validated (longitude ±180, latitude ±85.05112878, the range Redis accepts).
- `geodist(key, a, b, unit)` returns the great-circle (haversine) distance in `m`, `km` or `mi`.
- `geosearch(key, longitude, latitude, radius, unit)` returns the members within the radius.

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.geoadd("stores", [
  { longitude: 13.4050, latitude: 52.5200, member: "berlin-mitte" },
  { longitude: 13.2846, latitude: 52.5163, member: "berlin-charlottenburg" },
  { longitude: 11.5820, latitude: 48.1351, member: "munich" }
]);

console.log(Math.round(await db.geodist("stores", "berlin-mitte", "munich", "km")), "km");
console.log(await db.geosearch("stores", 13.40, 52.52, 10, "km"));
await db.close();
```

```text output
504 km
[ 'berlin-mitte', 'berlin-charlottenburg' ]
```

## Use cases {#use-cases}

Store locators, delivery zones for a modest number of drivers, event check-in radius, nearest-office routing.

## Advantages {#advantages}

No spatial extension or separate service; data persists with everything else.

## Limitations and considerations {#limitations}

- A geo set is one record; `geosearch` computes the distance to every member. Suitable for hundreds to low thousands of members, not millions.
- Results are not sorted by distance; sort them yourself with `geodist` if needed.
- Haversine assumes a spherical Earth (error well under 1% for typical distances).

## FAQ {#faq}

### Can I update a member's position?

Call `geoadd` again with the same member; it replaces the coordinates.

### Is it available over gRPC?

Yes, through the generic `Call` RPC, and over HTTP RPC. Not over the Redis protocol.

## Related {#related}

- [Geospatial documentation](/features/geospatial/)
- [Getting started](/blog/getting-started-with-ssdiskdb/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
