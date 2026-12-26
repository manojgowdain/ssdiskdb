---
title: "NestJS Module for SSDiskDB"
description: "Use SSDiskDB in NestJS: a global module that connects at start, a service that gets the client injected, and a clean close when the app stops."
keywords: ["NestJS SSDiskDB", "NestJS cache module", "NestJS key-value database"]
slug: /frameworks/nestjs/
sidebar_label: "NestJS"
sidebar_position: 4
---

```bash
npm install @manojgowdain/ssdiskdb
```

## The module {#module}

```ts title="src/ssdiskdb.module.ts"
import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { connect, type SSDiskDBClient } from "@manojgowdain/ssdiskdb";

export const SSDISKDB = Symbol("SSDISKDB");

@Global()
@Module({
  // Nest waits for the connection before it starts
  providers: [{ provide: SSDISKDB, useFactory: () => connect(process.env.SSDISKDB_URL!) }],
  exports: [SSDISKDB]
})
export class SSDiskDBModule implements OnApplicationShutdown {
  constructor(@Inject(SSDISKDB) private readonly db: SSDiskDBClient) {}

  async onApplicationShutdown() {
    await this.db.close();
  }
}
```

## Use it in a service {#service}

```ts title="src/products.service.ts"
import { Inject, Injectable } from "@nestjs/common";
import type { SSDiskDBClient } from "@manojgowdain/ssdiskdb";
import { SSDISKDB } from "./ssdiskdb.module.js";

@Injectable()
export class ProductsService {
  constructor(@Inject(SSDISKDB) private readonly db: SSDiskDBClient) {}

  async list() {
    const hit = await this.db.get("products");
    if (hit !== undefined) return { cached: true, products: hit };

    const products = [{ id: 1, name: "Lamp" }]; // from your database
    await this.db.set("products", products, { ttl: 60_000 });
    return { cached: false, products };
  }
}
```

## The application {#app}

```ts title="src/app.module.ts"
import { Controller, Get, Inject, Module } from "@nestjs/common";
import { ProductsService } from "./products.service.js";
import { SSDiskDBModule } from "./ssdiskdb.module.js";

@Controller("products")
class ProductsController {
  constructor(@Inject(ProductsService) private readonly products: ProductsService) {}

  @Get()
  list() {
    return this.products.list();
  }
}

@Module({ imports: [SSDiskDBModule], controllers: [ProductsController], providers: [ProductsService] })
export class AppModule {}
```

```ts title="src/main.ts"
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";

const app = await NestFactory.create(AppModule);
app.enableShutdownHooks(); // without this, nothing is closed on SIGTERM
await app.listen(process.env.PORT ?? 3000);
```

This is an ES module project (`"type": "module"`). In a CommonJS project, leave out the `.js` in the imports and put the code of `main.ts` in an `async` function.

## In tests {#tests}

Replace the client with your own object:

```ts
const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(SSDISKDB)
  .useValue({ get: async () => undefined, set: async () => 1, close: async () => {} })
  .compile();
```
