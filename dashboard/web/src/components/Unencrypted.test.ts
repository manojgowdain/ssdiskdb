import { expect, it } from "vitest";
import { unencrypted } from "./Unencrypted";

it("warns only for plain HTTP from another computer", () => {
  const at = (url: string) => unencrypted(new URL(url));
  for (const url of ["http://192.168.1.13:8970", "http://db.example.com", "http://127.0.0.1.example.com"]) expect(at(url), url).toBe(true);
  for (const url of ["http://localhost:8970", "http://127.0.0.1:8970", "http://[::1]:8970", "https://192.168.1.13:8970"]) expect(at(url), url).toBe(false);
});
