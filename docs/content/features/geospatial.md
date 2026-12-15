---
title: "Geospatial Distance and Radius Search"
description: "Store longitude and latitude in SSDiskDB geo sets, compute haversine distances in meters, kilometers or miles, and find members within a radius in Node.js."
keywords: ["SSDiskDB geospatial API","Node.js geospatial key-value storage","geoadd geodist geosearch","Haversine distance","calculate member distance with SSDiskDB","search coordinates by radius in Node.js"]
slug: /features/geospatial/
sidebar_position: 12
---

SSDiskDB provides `geoadd`, `geodist`, and `geosearch` for small geospatial collections. Distance is calculated from stored longitude/latitude pairs with a Haversine calculation.

## How it works {#how-it-works}

Add members with coordinate objects, then request distance between two members or search around a supplied coordinate and radius. Distances can be requested in meters, kilometers, or miles.

## Example {#example}

```js
await db.geoadd("stores", [
  { longitude: -73.98, latitude: 40.75, member: "north" },
  { longitude: -73.95, latitude: 40.72, member: "south" },
]);
const km = await db.geodist("stores", "north", "south", "km");
```

## Limitations and trade-offs {#limitations}

This is not a spatial index or a full Redis GEO implementation. Search traverses the stored collection, and the feature is not exposed through gRPC or RESP. It is best suited to small application datasets.

## Frequently asked questions {#faq}

### Which distance units are supported? {#faq-1}

The methods support meters, kilometers, and miles.

### Does geosearch use a geographic index? {#faq-2}

No. The current implementation calculates distances over stored entries.

## Related documentation {#related}

- [JSON Documents in SSDiskDB](/features/json/)
- [Streams in SSDiskDB](/features/streams/)
- [SSDiskDB API Reference](/api/)
