import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  canCacheGet,
  createCrmReminder,
  fetchCommercialOffers,
  fetchCrmEvents,
  fetchOrders,
  requestJsonWithInit,
} from "@/lib/api";
import { LEGACY_COMPANY_ID, setActiveCompanyId } from "@/lib/company-context";
import { saveAuthSessionToStorage } from "@/lib/storage";
import { server } from "./server";

const SIRNICE_ID = "11111111111111111111111111111111";

function countGets() {
  const counts = { events: 0, orders: 0, offers: 0 };
  server.use(
    http.get("/api/crm/clients/5/events", () => {
      counts.events += 1;
      return HttpResponse.json({ items: [] });
    }),
    http.get("/api/orders", () => {
      counts.orders += 1;
      return HttpResponse.json({ items: [] });
    }),
    http.get("/api/commercial-offers", () => {
      counts.offers += 1;
      return HttpResponse.json({ items: [] });
    }),
    http.post("/api/crm/clients/5/reminders", () => HttpResponse.json({ reminder: { id: 1 } })),
    http.post("/api/commercial-offers/9/callback", () => HttpResponse.json({ ok: true })),
    http.post("/api/commercial-offers/9/close", () => HttpResponse.json({ ok: true })),
  );
  return counts;
}

beforeEach(() => {
  saveAuthSessionToStorage({
    token: "token",
    user: {
      id: 1, username: "u", role: "user", fullName: "u", onecUsername: "", hasOnecPassword: false,
      hasRecoverableAppPassword: false, isActive: true, createdAt: "", updatedAt: "",
    },
  });
});

afterEach(() => setActiveCompanyId(null));

describe("canCacheGet", () => {
  test("allows SIRNICE except assignment and distribution paths and auth", () => {
    setActiveCompanyId(SIRNICE_ID);
    expect(canCacheGet("/api/crm/clients/5/events")).toBe(true);
    expect(canCacheGet("/api/crm/queue")).toBe(false);
    expect(canCacheGet("/api/crm/clients/5/allocation")).toBe(false);
    expect(canCacheGet("/api/crm/distribution/preview")).toBe(false);
    expect(canCacheGet("/api/auth/me")).toBe(false);
  });
});

describe("targeted GET cache invalidation", () => {
  test("SIRNICE reads are cached", async () => {
    setActiveCompanyId(SIRNICE_ID);
    const counts = countGets();
    await fetchCrmEvents(5);
    await fetchCrmEvents(5);
    expect(counts.events).toBe(1);
  });

  test("a write in /api/crm drops that family but keeps other families", async () => {
    setActiveCompanyId(SIRNICE_ID);
    const counts = countGets();
    await fetchCrmEvents(5);
    await fetchOrders();
    await createCrmReminder(5, { dueAt: "2026-12-11T05:00:00Z" });
    await fetchCrmEvents(5);
    await fetchOrders();
    expect(counts.events).toBe(2);
    expect(counts.orders).toBe(1);
  });

  test("a write in /api/commercial-offers drops the offers list", async () => {
    setActiveCompanyId(SIRNICE_ID);
    const counts = countGets();
    await fetchCommercialOffers();
    await fetchOrders();
    await requestJsonWithInit("/api/commercial-offers/9/close", { method: "POST" }, "x");
    await fetchCommercialOffers();
    await fetchOrders();
    expect(counts.offers).toBe(2);
    expect(counts.orders).toBe(1);
  });

  test("a write in /api/commercial-offers also drops the CRM family (reminders, action queue)", async () => {
    setActiveCompanyId(SIRNICE_ID);
    const counts = countGets();
    await fetchCrmEvents(5);
    await fetchOrders();
    await requestJsonWithInit("/api/commercial-offers/9/callback", { method: "POST" }, "x");
    await fetchCrmEvents(5);
    await fetchOrders();
    expect(counts.events).toBe(2);
    expect(counts.orders).toBe(1);
  });

  test("legacy company keeps caching too", async () => {
    setActiveCompanyId(LEGACY_COMPANY_ID);
    const counts = countGets();
    await fetchOrders();
    await fetchOrders();
    expect(counts.orders).toBe(1);
  });
});
