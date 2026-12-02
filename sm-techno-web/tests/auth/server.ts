import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { LEGACY_COMPANY_ID } from "@/lib/company-context";
import { loadAuthSessionFromStorage } from "@/lib/storage";

export const server = setupServer(http.get("/api/companies", () => HttpResponse.json({
  isOwner: false,
  items: [{
    id: LEGACY_COMPANY_ID,
    name: "СМ ТЕХНО",
    isLegacy: true,
    role: loadAuthSessionFromStorage()?.user.role === "admin" ? "admin" : "manager",
    timezone: "Europe/Moscow",
    capabilities: { onec: true },
  }],
})));
