import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveReceiptRoutes} from '../supabase/functions/receipt-workspace/routes.mjs';
import {receiptSweepRoutes} from '../supabase/functions/receipt-workspace/runtime.mjs';

const U=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const template={routeKey:'template',projectId:U(1),ownerId:U(2),registryId:'general',
  driveId:'accounting-drive',rootId:'receipt-root'};
const templates=new Map([[template.routeKey,template]]);
const row={routeKey:'volunteer',projectId:U(1),ownerId:U(3),registryId:'general',
  templateRouteKey:'template',driveId:null,rootId:null,pendingSince:'2026-12-04T12:00:00Z'};

test('private route rows provision new members and exact project destinations without changing credentials',()=>{
  const member=resolveReceiptRoutes(templates,[row]).get('volunteer');
  assert.deepEqual(member,{routeKey:'volunteer',projectId:U(1),ownerId:U(3),registryId:'general',
    driveId:template.driveId,rootId:template.rootId,scanAuthorized:true,pendingSince:row.pendingSince});
  const project={...row,projectId:U(4),registryId:'drive:synthetic-project',rootId:template.rootId,driveId:template.driveId};
  assert.equal(resolveReceiptRoutes(templates,[project]).get('volunteer').projectId,U(4));
  assert.equal(resolveReceiptRoutes(templates,[{...project,driveId:null}]).get('volunteer').driveId,null);
  for(const invalid of [{...row,projectId:U(4)},{...row,templateRouteKey:'unknown'},
    {...row,ownerId:'another-user'},{...row,driveId:'unapproved-drive'},
    {...project,rootId:'../wrong'},{...row,pendingSince:'tomorrow'},
    {...row,registryId:'https://unapproved.example/' }]) {
    assert.throws(()=>resolveReceiptRoutes(templates,[invalid]),/Invalid receipt route/);
  }
  assert.throws(()=>resolveReceiptRoutes(templates,[row,row]),/Invalid receipt route/);
});

test('bounded recovery visits every pending route even when oldest routes stay blocked',()=>{
  const routes=resolveReceiptRoutes(templates,Array.from({length:11},(_,n)=>({...row,
    routeKey:'route-'+n,ownerId:U(n+10),pendingSince:n===10?null:`2026-12-04T12:${String(n).padStart(2,'0')}:00Z`})));
  const batches=[0,1,2].map(slot=>receiptSweepRoutes(routes,slot*15*60000));
  assert.ok(batches.every(batch=>batch.length===4 && new Set(batch).size===4));
  assert.equal(new Set(batches.flat()).size,10);
  assert.ok(batches.every(batch=>!batch.includes('route-10')));
  assert.deepEqual(receiptSweepRoutes(resolveReceiptRoutes(templates,[{...row,pendingSince:null}])),[]);
});
