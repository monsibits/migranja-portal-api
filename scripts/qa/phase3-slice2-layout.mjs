import { requirePreview } from "../test-target.mjs";
requirePreview("phase3-slice2-layout.mjs");
import fs from "node:fs";

const sizes = [
  ["390x844", { width: 390, height: 844 }],
  ["768x1024", { width: 768, height: 1024 }],
  ["1024x768", { width: 1024, height: 768 }],
];

export async function measureLayout(page, name) {
  return page.evaluate((screen) => {
    const root = document.querySelector("#client-main") || document.querySelector(".portal-main") || document.body;
    const visible = (el) => {
      if (!el || el.closest("[hidden], [aria-hidden='true']")) return false;
      const details = el.closest("details:not([open])");
      if (details && !el.closest("summary")) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    };
    const label = (el) => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""} "${(el.textContent || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
    const overflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
    const smallTargets = [];
    for (const el of root.querySelectorAll("a[href], button, summary, input, select, textarea")) {
      if (!visible(el) || el.type === "hidden") continue;
      let target = el;
      if ((el.type === "checkbox" || el.type === "radio") && (el.closest("label") || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)))) {
        target = el.closest("label") || document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      }
      const r = target.getBoundingClientRect();
      if (r.height < 43.5 || r.width < 43.5) smallTargets.push(`${label(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    const smallText = [];
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (!visible(el) || el instanceof SVGElement) continue;
      if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const f = parseFloat(getComputedStyle(el).fontSize);
      if (f < 15) smallText.push(`${label(el)} ${f}px`);
    }
    const charts = [...document.querySelectorAll("svg.month-chart text, .bar-chart svg text, svg text")].filter(visible).map((el) => {
      const m = el.getScreenCTM();
      const scale = m ? Math.hypot(m.a, m.b) : 1;
      return Math.round(parseFloat(getComputedStyle(el).fontSize) * scale * 10) / 10;
    });
    return {
      screen, overflow,
      smallTargets: [...new Set(smallTargets)],
      smallText: [...new Set(smallText)],
      chartLabels: charts.length,
      minChartLabel: charts.length ? Math.min(...charts) : null,
    };
  }, name);
}

export function createLayoutRecorder() {
  const results = [];
  async function check(page, name) {
    const original = page.viewportSize();
    for (const [size, vp] of sizes) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(100);
      const r = await measureLayout(page, name);
      r.size = size;
      results.push(r);
    }
    if (original) await page.setViewportSize(original);
  }
  async function finish(pageFactory) {
    fs.mkdirSync("/workspace/migranja-v2/phase3/reg-final", { recursive: true });
    if (pageFactory) await pageFactory(async (page, name) => {
      const r = await measureLayout(page, name);
      const v = page.viewportSize();
      r.size = `${v.width}x${v.height}`;
      results.push(r);
    });
    fs.writeFileSync("/workspace/migranja-v2/phase3/reg-final/layout.json", JSON.stringify(results, null, 2));
    const bad = results.filter((r) => r.overflow > 0 || r.smallTargets.length || r.smallText.length || (r.minChartLabel !== null && r.minChartLabel < 12) || (r.screen === "owner dashboard" && !r.chartLabels));
    for (const r of results) {
      console.log(`${bad.includes(r) ? "LAYOUT ISSUE" : "LAYOUT OK"} ${r.screen} ${r.size}: overflow ${r.overflow}px, small targets ${r.smallTargets.length}, text under 15px ${r.smallText.length}${r.chartLabels ? `, chart labels min ${r.minChartLabel}px` : ""}`);
    }
    if (bad.length) throw new Error(JSON.stringify(bad, null, 2));
    if (!results.length) throw new Error("No screens were checked");
  }
  return { check, finish };
}
