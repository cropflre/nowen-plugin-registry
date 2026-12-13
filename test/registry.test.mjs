import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { canonicalJson, signDocument, validatePublicRuntime, verifySignedDocument } from "../scripts/lib.mjs";

test("canonical JSON recursively sorts object keys", () => {
  assert.equal(canonicalJson({ z: 1, a: { y: 2, b: 3 }, list: [{ d: 4, c: 5 }] }), '{"a":{"b":3,"y":2},"list":[{"c":5,"d":4}],"z":1}');
});

test("Registry documents use the same Ed25519 canonical signature contract as Nowen", () => {
  const pair = crypto.generateKeyPairSync("ed25519");
  const signed = signDocument({ protocolVersion: 2, sequence: 1, extensions: [] }, pair.privateKey);
  assert.equal(verifySignedDocument(signed, pair.publicKey), true);
  assert.equal(verifySignedDocument({ ...signed, sequence: 2 }, pair.publicKey), false);
});

test("Publisher signatures cover the raw SHA256 digest", () => {
  const pair = crypto.generateKeyPairSync("ed25519");
  const digest = crypto.createHash("sha256").update("artifact").digest();
  const signature = crypto.sign(null, digest, pair.privateKey);
  assert.equal(crypto.verify(null, digest, pair.publicKey, signature), true);
  assert.equal(crypto.verify(null, crypto.createHash("sha256").update("tampered").digest(), pair.publicKey, signature), false);
});

test("Public Registry accepts zero-permission V2.1 declarative packages", () => {
  assert.doesNotThrow(() => validatePublicRuntime({
    apiVersion: 2,
    runtime: "declarative",
    nowen: ">=1.6.0 <2.0.0",
    permissions: [],
  }, "nowenlab.theme-pack@1.0.0"));

  assert.throws(() => validatePublicRuntime({
    apiVersion: 2,
    runtime: "declarative",
    nowen: ">=1.6.0 <2.0.0",
    permissions: ["notes:read"],
  }, "nowenlab.theme-pack@1.0.0"), /不能请求权限/);

  assert.throws(() => validatePublicRuntime({
    apiVersion: 2,
    runtime: "declarative",
    nowen: ">=1.5.0 <2.0.0",
    permissions: [],
  }, "nowenlab.theme-pack@1.0.0"), /Nowen >=1\.6\.0/);
});

test("Node publication is limited to signed nowenlab official metadata", () => {
  const version = { apiVersion: 2, runtime: "node-action", nowen: ">=1.5.0 <2.0.0", permissions: ["capture:write"] };
  const coordinate = "nowenlab.wechat-capture@1.0.0";
  assert.doesNotThrow(() => validatePublicRuntime(version, coordinate, { publisher: "nowenlab", trustLevel: "official" }));
  for (const extension of [{}, { publisher: "nowenlab", trustLevel: "community" }, { publisher: "nowenlab", trustLevel: "verified" }, { publisher: "other", trustLevel: "official" }]) {
    assert.throws(() => validatePublicRuntime(version, coordinate, extension), /nowenlab 官方 Node/);
  }
  assert.throws(() => validatePublicRuntime({ ...version, apiVersion: 1 }, coordinate, { publisher: "nowenlab", trustLevel: "official" }), /Public Beta/);
});

import {checkJob,confirmed,digest,makePublication,withdrawal,releaseScreens} from '../scripts/community.mjs';

test('社区代签绑定审核摘要、发布者、权限和版本，禁止覆盖及越权发布',()=>{
  const {privateKey}=crypto.generateKeyPairSync('ed25519');
  const secret=privateKey.export({type:'pkcs8',format:'pem'});
  const registry={root:{validUntil:'2031-08-25T00:00:00Z'},publishers:[],extensions:[],advisories:[],release:{sequence:7}};
  const job={id:crypto.randomUUID(),pluginId:'community.u0123456789abcdef.alice.demo',version:'1.0.0',runtime:'sandbox-js',permissions:[],status:'publishing',digest:digest('demo')};
  const manifest={...job,id:job.pluginId,apiVersion:2,publisher:'community',engines:{nowen:'>=1.6.0'}};
  const {extension,registration}=makePublication(job,manifest,registry,secret);
  assert.equal(extension.trustLevel,'community');
  assert.ok(crypto.verify(null,Buffer.from(job.digest,'hex'),registration.keys[0].publicKey,Buffer.from(extension.versions[0].signature,'base64')));
  assert.throws(()=>checkJob({...job,pluginId:'nowenlab.demo'}));
  assert.throws(()=>makePublication(job,{...manifest,permissions:['notes:read']},registry,secret));
  assert.throws(()=>makePublication(job,{...manifest,publisher:'nowenlab'},registry,secret));
  registry.extensions=[extension];
  assert.throws(()=>makePublication(job,manifest,registry,secret));
  const removing={...job,status:'removing'};
  assert.throws(()=>withdrawal({...removing,digest:digest('other')},registry));
  const advisory=withdrawal(removing,registry);
  assert.equal(advisory.action,'disable');
  assert.equal(advisory.affectedVersionRange,'<=1.0.0');
  registry.extensions=[];
  registry.advisories=[advisory];
  assert.throws(()=>makePublication(job,manifest,registry,secret));
});

test('回执要求有效签名、最新目录及准确摘要，下架还须匹配签名公告',()=>{
  const pair=crypto.generateKeyPairSync('ed25519');
  const registry={root:{publicKey:pair.publicKey,keyId:'test'},release:{sequence:7}};
  const job={id:crypto.randomUUID(),pluginId:'community.u0123456789abcdef.alice.demo',version:'1.0.0',status:'publishing',digest:digest('demo')};
  const index={signerKeyId:'test',sequence:7,expiresAt:new Date(Date.now()+60000).toISOString(),extensions:[{id:job.pluginId,versions:[{version:job.version,sha256:job.digest}]}],advisories:[]};
  const signed=signDocument(index,pair.privateKey);
  assert.ok(confirmed(job,signed,registry));
  assert.equal(confirmed(job,{...signed,sequence:9},registry),false);
  assert.equal(confirmed({...job,digest:digest('other')},signed,registry),false);
  assert.equal(confirmed(job,signDocument({...index,sequence:6},pair.privateKey),registry),false);
  const removal={...job,status:'removing'};
  assert.equal(confirmed(removal,signDocument({...index,extensions:[]},pair.privateKey),registry),false);
  const notice=signDocument({id:'community-'+job.id,pluginId:job.pluginId,action:'disable',state:'active'},pair.privateKey);
  assert.ok(confirmed(removal,signDocument({...index,extensions:[],advisories:[notice]},pair.privateKey),registry));
});

test('截图按审批序号和格式生成固定文件名，缺少摘要的历史版本不能清理',()=>{
  const job={images:['image/jpeg','image/webp'],imageDigests:[digest('a'),digest('b')]};
  assert.deepEqual(releaseScreens(job).map(item=>item.file),['screen-0.jpeg','screen-1.webp']);
  assert.equal(releaseScreens({images:[]}),null);
  assert.throws(()=>releaseScreens({...job,imageDigests:[]}));
  assert.throws(()=>releaseScreens({...job,images:['../bad','image/webp']}));
});
