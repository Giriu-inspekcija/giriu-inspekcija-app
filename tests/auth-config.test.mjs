import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT_REF, PREVIEW_URL, LIVE_URL, CLOUDFLARE_URL, CLOUDFLARE_PAGES_URL, loadTemplates, makePatch,
  diffKeys, verifyConfig
} from '../scripts/sync-supabase-auth.mjs';

test('project is locked to the existing GI pilot', () => {
  assert.equal(PROJECT_REF,'mkhxokzuietqgjdpkcqq');
  assert.ok(PREVIEW_URL.startsWith('https://deploy-preview-5--starlit-shortbread-a38110.netlify.app/'));
  assert.equal(LIVE_URL,'https://starlit-shortbread-a38110.netlify.app/pilot/');
  assert.equal(CLOUDFLARE_URL,'https://komanda.giriuinspekcija.lt/pilot/');
  assert.equal(CLOUDFLARE_PAGES_URL,'https://giriu-inspekcija-app.pages.dev/pilot/');
});

test('3 bilingual emails offer an English action on the same confirmation link', () => {
  const templates = loadTemplates();
  const englishActions={confirmation:'Confirm your email',magic_link:'Sign in to the app',recovery:'Reset your password'};
  assert.equal(Object.keys(templates).length,6);
  for(const key of ['confirmation','magic_link','recovery']){
    assert.ok(templates['mailer_subjects_'+key].includes('Girių inspekcija'));
    const html=templates['mailer_templates_'+key+'_content'];
    assert.ok(html.includes('{{ .ConfirmationURL }}'));
    assert.equal((html.match(/\{\{\s*\.ConfirmationURL\s*\}\}/g)||[]).length,1);
    assert.ok(html.includes('lang="lt"'));
    assert.ok(html.includes('lang="en"'));
    const action=html.match(/<a href="\{\{ \.ConfirmationURL \}\}"[^>]*>([\s\S]*?)<\/a>/)?.[1];
    assert.ok(action?.includes('<span lang="en">'+englishActions[key]+'</span>'));
    assert.ok(html.includes('Do not share this one-time link.'));
  }
});

test('old localhost fallback becomes GI Cloudflare and keeps preview, Netlify and existing redirects', () => {
  const current={site_url:'http://localhost:3000',uri_allow_list:'https://example.org/auth,https://app.giriuinspekcija.lt/'};
  const p=makePatch(current);
  assert.equal(p.site_url,CLOUDFLARE_URL);
  assert.ok(p.uri_allow_list.includes('https://example.org/auth'));
  assert.ok(p.uri_allow_list.includes('https://app.giriuinspekcija.lt/'));
  assert.ok(p.uri_allow_list.includes(PREVIEW_URL));
  assert.ok(p.uri_allow_list.includes(LIVE_URL));
  assert.ok(p.uri_allow_list.includes(CLOUDFLARE_URL));
  assert.ok(p.uri_allow_list.includes(CLOUDFLARE_PAGES_URL));
  assert.ok(!Object.keys(p).some(k=>k.includes('smtp')));
});

test('configured production site URL is preserved', () => {
  const p=makePatch({site_url:'https://app.giriuinspekcija.lt/',uri_allow_list:''});
  assert.equal(p.site_url,undefined);
  assert.deepEqual(p.uri_allow_list,[PREVIEW_URL,LIVE_URL,CLOUDFLARE_URL,CLOUDFLARE_PAGES_URL].join(','));
});

test('old Netlify Site URL now defaults to permanent GI domain without removing old logins',()=>{
  const patch=makePatch({site_url:LIVE_URL,uri_allow_list:LIVE_URL});
  assert.equal(patch.site_url,CLOUDFLARE_URL);
  assert.ok(patch.uri_allow_list.split(',').includes(LIVE_URL));
  assert.ok(patch.uri_allow_list.split(',').includes(CLOUDFLARE_URL));
});
test('second run is idempotent', () => {
  const current={site_url:CLOUDFLARE_URL,uri_allow_list:[PREVIEW_URL,LIVE_URL,CLOUDFLARE_URL,CLOUDFLARE_PAGES_URL].join(',')};
  const patch=makePatch(current);
  assert.deepEqual(diffKeys({...current,...patch},patch),[]);
  assert.deepEqual(verifyConfig({...current,...patch},patch),[]);
});

test('readonly verify handles same redirect urls in different order',()=>{
  const p=makePatch({site_url:LIVE_URL,uri_allow_list:'https://gi.example/'});
  const actual={...p,uri_allow_list:[LIVE_URL,PREVIEW_URL,'https://gi.example/',CLOUDFLARE_URL,CLOUDFLARE_PAGES_URL].join(',')};
  assert.deepEqual(verifyConfig(actual,p),[]);
});

test('rejects bad configuration and insecure redirect base',()=>{
  assert.throws(()=>makePatch({}),/site_url/);
  assert.throws(()=>makePatch({site_url:'ftp://attacker.example',uri_allow_list:''}),/insecure site_url/);
  assert.throws(()=>makePatch({site_url:PREVIEW_URL,uri_allow_list:{any:'object'}}),/uri_allow_list/);
});

test('email-only deployment changes exactly six template fields and preserves redirects, credentials and settings',()=>{
  const current={site_url:'http://localhost:3000',uri_allow_list:'https://existing.example/auth',
    smtp_pass:'synthetic-secret',external_google_enabled:true};
  const templates=loadTemplates();
  const patch=makePatch(current,templates,{templatesOnly:true});
  assert.deepEqual(patch,templates);
  assert.equal(Object.keys(patch).length,6);
  const updated={...current,...patch};
  for(const key of Object.keys(current))assert.equal(updated[key],current[key]);
  assert.throws(()=>makePatch(current,{...templates,uri_allow_list:'https://unexpected.example/'},{templatesOnly:true}),/Unexpected email template key/);
  for(const [key,subject]of Object.entries(templates).filter(([key])=>key.startsWith('mailer_subjects_'))){
    assert.match(subject,/Confirm your email|Your sign-in link|Reset your password/,key);
  }
});
