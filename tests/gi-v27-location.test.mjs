import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const app=read('pilot/app.js'),html=read('pilot/index.html'),sw=read('pilot/sw.js'),loc=read('pilot/incident-location.js'),build=read('scripts/build-pages.mjs');
test('GPS explicitly selects best fix without a second button',()=>{
 assert.match(loc,/navigator\.geolocation\.watchPosition/);
 assert.match(loc,/enableHighAccuracy:true,timeout:20000,maximumAge:0/);
 const gps=loc.slice(loc.indexOf("function startGps("),loc.indexOf("function openMapAt"));
 assert.doesNotMatch(gps,/fetch\(|localStorage|sessionStorage/);
 assert.match(gps,/writePoint\(\[\.\.\.best\.point\],gpsIndex\)/);
 assert.doesNotMatch(html,/id="incidentUseGps"/);
 assert.match(loc,/accuracy<best\.accuracy/);
 assert.match(loc,/clearWatch/);
 assert.match(loc,/writePoint\(\[\.\.\.best\.point\],gpsIndex\)/);
 assert.match(html,/id="mapGpsDot"/);
 assert.match(loc,/token!==generation/);
 assert.ok(app.includes('incidentLocation.reset()'));
});
test('map is opt-in, attributed, and chooses synthetic coordinates',()=>{
 assert.match(loc,/if\(panel\.hidden\)return/);
 assert.match(loc,/tile\.openstreetmap\.org/);
 assert.match(loc,/input\.value=format\(p\)/);
 assert.match(html,/© OpenStreetMap/);
 assert.match(html,/id="incidentMapPanel" hidden/);
 assert.match(loc,/pointerup/);
 assert.match(loc,/ArrowLeft/);
 assert.match(sw,/incident-location\.js/);
 assert.match(build,/pilot\/incident-location\.js/);
 assert.doesNotMatch(sw,/tile\.openstreetmap\.org/);
});

test('map moves with pointer and reuses still visible tiles',()=>{
 assert.match(loc,/pointermove/);
 assert.match(loc,/shift\(e.clientX-drag.x,e.clientY-drag.y\)/);
 assert.match(loc,/tileNodes.get\(key\)/);
 assert.doesNotMatch(loc,/replaceChildren\(\.\.\.nodes\)/);
 assert.match(html,/Ribotas duomenų režimas/);
});

test('multiple locations use bounded points and gestures do not add a pin',()=>{
 assert.match(loc,/allPoints\(\)\.length>=20/);
 assert.match(loc,/gestureConsumed/);
 assert.match(loc,/Math\.log2\(p\.scale\)/);
 assert.match(app,/gi_incident_points_draft/);
 assert.match(app,/p_extra_points:incidentLocation.getExtra\(\)/);
 assert.match(html,/map-fullscreen/);
});

test('map corner icons preserve selected incident location when recentering',()=>{
 assert.match(html,/class="map-corner"/);
 assert.match(html,/id="mapFullscreen"[^>]*aria-label="Visas ekranas"/);
 assert.doesNotMatch(html,/id="mapZoomIn"|id="mapZoomOut"|id="mapCenter"/);
 assert.match(loc,/liveButton.addEventListener\('click',toggleLive\)/);
 const live=loc.slice(loc.indexOf('function toggleLive()'),loc.indexOf("window.addEventListener('pagehide'"));
 assert.match(live,/watchPosition/);assert.doesNotMatch(live,/writePoint|showPointInfo|fetch\(|localStorage|sessionStorage/);
 assert.match(loc,/if\(select\)writePoint/);
 assert.match(loc,/mapAddGps'\).hidden=!multi/);
});

test('coordinate list uses compact remove glyph and a single map-close action',()=>{
 assert.match(html,/id="incidentPointsDetails"/);
 assert.match(html,/class="manual-coordinates"/);
 assert.match(loc,/el\('incidentMapOpen'\).hidden=true/);
 assert.match(loc,/el\('incidentMapOpen'\).hidden=false/);
 assert.match(loc,/glyph.className='remove-glyph'/);
 assert.match(html,/\.point-remove \.remove-glyph\{/);
});
