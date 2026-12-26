---
title: "Geospatial: JavaScript API"
description: "The geospatial methods of the SSDiskDB client for JavaScript and TypeScript: geoadd, geodist, geosearch, each with an example and its real answer."
keywords: ["SSDiskDB geoadd JavaScript","SSDiskDB geodist JavaScript","SSDiskDB geosearch JavaScript"]
slug: /api/geospatial/
sidebar_label: "Geospatial"
sidebar_position: 13
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

A geospatial key holds named places with a longitude and a latitude.

`db` is a [connected client](/api/client/).

## geoadd {#geoadd}

`geoadd(key, entries)`

Stores places as { longitude, latitude, member }.

**Answers:** The number of new places.

```js
await db.geoadd("places", [{ longitude: 77.5946, latitude: 12.9716, member: "Bengaluru" }, { longitude: 76.6394, latitude: 12.2958, member: "Mysuru" }]);
```

```js title="Answer"
2
```

## geodist {#geodist}

`geodist(key, first, second, unit?)`

Measures the distance between two places in m, km or mi.

**Answers:** The distance, or undefined if there is none.

```js
await db.geodist("places", "Bengaluru", "Mysuru", "km");
```

```js title="Answer"
128.016856022779
```

## geosearch {#geosearch}

`geosearch(key, longitude, latitude, radius, unit?)`

Finds places within a radius of a point.

**Answers:** An array of member names.

```js
await db.geosearch("places", 77.59, 12.97, 50, "km");
```

```js title="Answer"
[ 'Bengaluru' ]
```
