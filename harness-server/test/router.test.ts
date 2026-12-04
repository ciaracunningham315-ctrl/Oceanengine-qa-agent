import assert from "node:assert/strict";
import { test } from "node:test";
import type { Candidate, Category } from "../src/types.js";

process.env.HARNESS_MODEL_MODE = "extractive";
process.env.RAG_BASE_URL = "http://127.0.0.1:1";
const { decideRoute, scoreRouteProfiles } = await import("../src/router.js");
const global: Category = "CAT_GLOBAL_COMPLIANCE";
const ads: Category = "CAT_COMMERCIAL_ADS";

test("an exact platform governance rule overrides the commercial brand alias", async () => {
  const route = await decideRoute("我想核对《巨量营销平台服务积分管理规则》里的主体处置范围。");
  assert.deepEqual(route.projects, ["global"]);
  assert.deepEqual(route.categories, [global]);
});

test("a weak model category is checked against the remaining public project profiles", async () => {
  const requested: Category[][] = [];
  const lookup = async (categories: Category[]) => {
    requested.push(categories);
    const rows: Candidate[] = [{ project_id: "global", score: 0.02 }];
    if (categories.includes(ads)) rows.unshift({ project_id: "ocean_ad", score: 0.19 });
    return rows;
  };
  const result = await scoreRouteProfiles("那个标签校准制度怎么走复审？", [global], true, undefined, lookup);
  assert.equal(result.category_widened, true);
  assert.deepEqual(requested, [[global], [global, ads]]);
  assert.equal(result.candidates[0].project_id, "ocean_ad");
  requested.length = 0;
  assert.equal((await scoreRouteProfiles("那个标签校准制度怎么走复审？", [global], false, undefined, lookup)).category_widened, false);
  assert.deepEqual(requested, [[global]]);
});

test("version review recognizes an earlier update named before the comparison marker", async () => {
  const route = await decideRoute("千川六月发布的指引和三月那次更新相比，有哪些版本差异？");
  assert.equal(route.intent, "version_trace");
  assert.deepEqual(route.projects, ["qianchuan"]);
});
