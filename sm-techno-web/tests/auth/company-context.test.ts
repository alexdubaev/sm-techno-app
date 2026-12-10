import { describe, expect, test } from "vitest";

import { LEGACY_COMPANY_ID, rememberTabCompany, resolveTabCompany, type Company } from "@/lib/company-context";
import { clearCurrentUserSessionData } from "@/lib/storage";

const SIRNICE_ID = "11111111111111111111111111111111";

function company(id: string, name: string): Company {
  return { id, name, role: "admin", isLegacy: id === LEGACY_COMPANY_ID, timezone: "Europe/Moscow", capabilities: { onec: id === LEGACY_COMPANY_ID } };
}

const items = [company(LEGACY_COMPANY_ID, "СМ ТЕХНО"), company(SIRNICE_ID, "SIRNICE")];

describe("resolveTabCompany", () => {
  test("a new tab opens the last company remembered in localStorage", () => {
    rememberTabCompany(7, SIRNICE_ID);
    window.sessionStorage.clear();
    expect(resolveTabCompany(items, 7)?.id).toBe(SIRNICE_ID);
  });

  test("sessionStorage wins over the last company", () => {
    window.localStorage.setItem("sm-techno-last-company:7", SIRNICE_ID);
    window.sessionStorage.setItem("sm-techno-active-company:7", LEGACY_COMPANY_ID);
    expect(resolveTabCompany(items, 7)?.id).toBe(LEGACY_COMPANY_ID);
  });

  test("an explicit companyId link wins over the last company", () => {
    window.localStorage.setItem("sm-techno-last-company:7", SIRNICE_ID);
    window.history.replaceState(null, "", `/crm?companyId=${LEGACY_COMPANY_ID}`);
    expect(resolveTabCompany(items, 7)?.id).toBe(LEGACY_COMPANY_ID);
  });

  test("a remembered company the user no longer has is ignored", () => {
    window.localStorage.setItem("sm-techno-last-company:7", "22222222222222222222222222222222");
    expect(resolveTabCompany(items, 7)?.id).toBe(LEGACY_COMPANY_ID);
  });

  test("the last company belongs to one user only", () => {
    window.localStorage.setItem("sm-techno-last-company:8", SIRNICE_ID);
    expect(resolveTabCompany(items, 7)?.id).toBe(LEGACY_COMPANY_ID);
  });

  test("logout cleanup removes the remembered company", () => {
    window.localStorage.setItem("sm-techno-last-company:7", SIRNICE_ID);
    window.localStorage.setItem("sm-techno-last-company:8", SIRNICE_ID);
    clearCurrentUserSessionData();
    expect(window.localStorage.getItem("sm-techno-last-company:7")).toBeNull();
    expect(window.localStorage.getItem("sm-techno-last-company:8")).toBeNull();
  });
});
