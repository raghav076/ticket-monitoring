import test from "node:test";
import assert from "node:assert/strict";
import { decideProvider, defaultProviderState } from "../src/monitor.js";
const cfg={baselineOnly:true,targetDate:"2026-12-17",formatLabel:"Allu Cinemas",failureThreshold:6};
const p={key:"bookmyshow",label:"BookMyShow"};
const tick=(state,matched)=>decideProvider(state,{kind:"open",now:new Date(),extract:{matched,other:[],sessionCount:matched.length,showDates:[]}},cfg,p);
test("baseline existing shows and alert new shows once",()=>{
 const a={sid:"a",bookable:true}, b={sid:"b",bookable:true};
 const first=tick(defaultProviderState(),[a]);
 assert.equal(first.alerts.length,0);
 const next=tick(first.baseState,[a,b]);
 assert.equal(next.alerts.length,1);
 assert.equal(tick({...next.baseState,...next.alerts[0].statePatch},[a,b]).alerts.length,0);
});
test("previously unavailable show opens",()=>{
 const first=tick(defaultProviderState(),[{sid:"a",bookable:false}]);
 assert.equal(tick(first.baseState,[{sid:"a",bookable:true}]).alerts.length,1);
});
