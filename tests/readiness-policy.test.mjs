import assert from "node:assert/strict";
import test from "node:test";

import { constantTimeTextEqual, isSafeLoginUrl, normalizeAuthMode, trustedProxyIdentity } from "../lib/auth-policy.ts";
import { floorplanAnalysisDesignUpdate, floorplanAssessmentMessage, isCurrentFloorplanSuitable, isFloorplanReadyForGeneration, normalizeFloorplanAssessment } from "../lib/floorplan-assessment.ts";
import { positiveLimit, generationUsageLimits, usageLimitDecision } from "../lib/usage-policy.ts";

test("wrong drawing types are normalized into a hard room-extraction gate", () => {
  const assessment = normalizeFloorplanAssessment({ documentType: "ceiling_plan", suitableForRoomExtraction: true, confidence: 94, evidence: ["大量 H=2760 标高"], recommendedAction: "上传平面布置图" }, "asset-1", "2026-09-10T00:00:00.000Z");
  assert.equal(assessment.suitableForRoomExtraction, false);
  assert.equal(assessment.confidence, .94);
  assert.equal(isCurrentFloorplanSuitable(assessment, "asset-1"), false);
  assert.match(floorplanAssessmentMessage(assessment), /吊顶或标高图/);
  assert.equal(isCurrentFloorplanSuitable(assessment, "new-asset"), true);
});

test("valid floorplans remain eligible and unknown types fail closed", () => {
  assert.equal(normalizeFloorplanAssessment({ documentType: "floorplan", suitableForRoomExtraction: true, confidence: 88 }, "a").suitableForRoomExtraction, true);
  assert.equal(normalizeFloorplanAssessment({ documentType: "invented", suitableForRoomExtraction: true }, "a").suitableForRoomExtraction, false);
});

test("a confirmed floorplan can continue with complete reviewed manual room labels", () => {
  const rooms = [
    { id: "living", name: "客厅", kind: "living", x: 0, y: 0, width: 30, height: 30, source: "manual", reviewed: true },
    { id: "kitchen", name: "厨房", kind: "kitchen", x: 30, y: 0, width: 20, height: 20, source: "manual", reviewed: true },
    { id: "bathroom", name: "卫生间", kind: "bathroom", x: 50, y: 0, width: 15, height: 15, source: "manual", reviewed: true },
    { id: "bedroom", name: "卧室", kind: "bedroom", x: 0, y: 30, width: 25, height: 25, source: "manual", reviewed: true },
  ];
  const unknown = normalizeFloorplanAssessment({ documentType: "unknown", suitableForRoomExtraction: false, manualOverride: true }, "asset-1");
  assert.equal(isFloorplanReadyForGeneration(unknown, "asset-1", rooms), true);
  assert.equal(isFloorplanReadyForGeneration({ ...unknown, manualOverride: false }, "asset-1", rooms), false);
  assert.equal(isFloorplanReadyForGeneration(unknown, "asset-1", rooms.map((room, index) => index ? room : { ...room, reviewed: false })), false);

  const ceiling = normalizeFloorplanAssessment({ documentType: "ceiling_plan", suitableForRoomExtraction: false, manualOverride: true }, "asset-1");
  assert.equal(isFloorplanReadyForGeneration(ceiling, "asset-1", rooms), false);
});

test("a rejected reanalysis never sends an empty room list to project storage", () => {
  const assessment = normalizeFloorplanAssessment({ documentType: "unknown", suitableForRoomExtraction: false }, "asset-1");
  const update = floorplanAnalysisDesignUpdate(assessment, [], { planWidthMm: 0, planDepthMm: 0, boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100, dimensionSource: "estimated", notes: "" });
  assert.equal(Object.hasOwn(update, "rooms"), false);
  assert.equal(update.floorplanAssessment?.sourceAssetId, "asset-1");
});

test("trusted proxy identities require the configured secret", () => {
  const headers = new Headers({ "x-fangcun-auth-secret": "secret", "x-fangcun-user-id": "wechat:123", "x-fangcun-user-name": encodeURIComponent("小方") });
  assert.equal(trustedProxyIdentity(headers, "wrong"), null);
  assert.equal(trustedProxyIdentity(headers, "secret")?.id, "wechat:123");
  assert.equal(trustedProxyIdentity(headers, "secret")?.name, "小方");
  assert.equal(constantTimeTextEqual("abc", "abc"), true);
  assert.equal(constantTimeTextEqual("abc", "abd"), false);
  assert.equal(normalizeAuthMode("trusted_proxy"), "trusted_proxy");
  assert.equal(isSafeLoginUrl("https://login.example.cn/start"), true);
  assert.equal(isSafeLoginUrl("http://login.example.cn/start"), false);
});

test("daily usage protection accounts for the whole requested image set", () => {
  assert.equal(positiveLimit("20", 5), 20);
  assert.equal(positiveLimit("bad", 5), 0);
  assert.equal(usageLimitDecision({ platformUsed: 95, userUsed: 3, requestedUnits: 8, platformLimit: 100, userLimit: 20 }).code, "daily_platform_limit");
  assert.equal(usageLimitDecision({ platformUsed: 10, userUsed: 15, requestedUnits: 8, platformLimit: 100, userLimit: 20 }).code, "daily_user_limit");
  assert.equal(usageLimitDecision({ platformUsed: 10, userUsed: 3, requestedUnits: 8, platformLimit: 100, userLimit: 20 }).allowed, true);
});

test("explicit invalid generation limits fail closed rather than falling back or rounding",()=>{
  assert.deepEqual(generationUsageLimits({}),{platformLimit:500,userLimit:80});
  assert.deepEqual(generationUsageLimits({DAILY_GENERATION_COST_LIMIT:"",USER_DAILY_GENERATION_LIMIT:""}),{platformLimit:500,userLimit:80});
  for(const value of [0,"0",-1,"-1","invalid","1.5",1.5,NaN,Infinity,"Infinity","1e3"," 20 "," ",true,null,[],{},100001,"100001",Number.MAX_SAFE_INTEGER+1]){
    assert.equal(positiveLimit(value,500),0,String(value));
    for(const key of ["DAILY_GENERATION_COST_LIMIT","USER_DAILY_GENERATION_LIMIT"])assert.equal(generationUsageLimits({[key]:value}),null);
  }
  assert.deepEqual(generationUsageLimits({DAILY_GENERATION_COST_LIMIT:"100000",USER_DAILY_GENERATION_LIMIT:"1"}),{platformLimit:100000,userLimit:1});
  assert.deepEqual(generationUsageLimits({DAILY_GENERATION_COST_LIMIT:""},{DAILY_GENERATION_COST_LIMIT:"8",USER_DAILY_GENERATION_LIMIT:"2"}),{platformLimit:8,userLimit:2},"an empty runtime binding must not replace a smaller process limit with a larger default");
  for(const value of [0,"0","invalid",null])assert.equal(generationUsageLimits({DAILY_GENERATION_COST_LIMIT:value},{DAILY_GENERATION_COST_LIMIT:"8",USER_DAILY_GENERATION_LIMIT:"2"}),null,"explicit invalid bindings must not fall through to a valid process setting");
  const valid={platformUsed:0,userUsed:0,requestedUnits:1,platformLimit:500,userLimit:80};
  for(const key of Object.keys(valid))for(const value of [-1,NaN,Infinity,0.5])assert.equal(usageLimitDecision({...valid,[key]:value}).code,"generation_limits_unavailable");
  for(const key of ["requestedUnits","platformLimit","userLimit"])assert.equal(usageLimitDecision({...valid,[key]:0}).code,"generation_limits_unavailable");
});
