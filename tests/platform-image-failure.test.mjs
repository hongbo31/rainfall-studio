import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  stdin: {
    contents: "export { platformImageFailure } from './src/shared/platform-image';",
    resolveDir: path.resolve(import.meta.dirname, ".."),
  },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const shared = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require"])(shared, shared.exports, createRequire(import.meta.url));
const { platformImageFailure } = shared.exports;
const privateDetails = "fixture-key-and-provider-response";

test("an address rejection reaches the image dialog as a DNS or proxy diagnostic", () => {
  const reply = platformImageFailure(Error("HTTP_ADDRESS_REJECTED"));
  assert.equal(reply.code, "HTTP_ADDRESS_REJECTED");
  assert.match(reply.message, /地址.*(?:DNS|代理)/u);
  assert.deepEqual(platformImageFailure(Error(reply.code)), reply);
});

test("native DNS errors survive the public reply without the native error text", () => {
  for (const code of ["ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "EAI_FAIL"]) {
    const error = Object.assign(Error("getaddrinfo " + privateDetails), { code });
    const reply = platformImageFailure(error);
    assert.equal(reply.code, "HTTP_DNS_FAILED");
    assert.match(reply.message, /解析.*DNS/u);
    assert.equal(reply.message.includes(privateDetails), false);
    assert.deepEqual(platformImageFailure(Error(reply.code)), reply);
  }
});

test("transport TLS errors reach the image dialog without certificate error details", () => {
  for (const code of ["ERR_TLS_CERT_ALTNAME_INVALID", "ERR_SSL_WRONG_VERSION_NUMBER", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]) {
    const error = Object.assign(Error("HTTP_REQUEST_FAILED", { cause: Error(privateDetails) }), { code });
    const reply = platformImageFailure(error);
    assert.equal(reply.code, "HTTP_TLS_FAILED");
    assert.match(reply.message, /HTTPS.*时间.*代理/u);
    assert.equal(reply.message.includes(privateDetails), false);
    assert.deepEqual(platformImageFailure(Error(reply.code)), reply);
  }
});

test("an image timeout asks the user to check the result before another request", () => {
  for (const error of [Error("HTTP_TIMEOUT"), Object.assign(Error("HTTP_REQUEST_FAILED"), { code: "ETIMEDOUT" })]) {
    const reply = platformImageFailure(error);
    assert.equal(reply.code, "HTTP_TIMEOUT");
    assert.match(reply.message, /超时.*核对.*结果.*重试/u);
  }
});

test("known provider codes stay public and arbitrary exception text stays private", () => {
  for (const code of ["IMAGE_HTTP_400", "IMAGE_HTTP_401", "IMAGE_HTTP_402", "IMAGE_HTTP_403", "IMAGE_HTTP_429", "IMAGE_HTTP_418"]) {
    const reply = platformImageFailure(Error(code, { cause: privateDetails }));
    assert.equal(reply.code, code);
    assert.equal(reply.message.includes(privateDetails), false);
  }
  for (const error of [Error(privateDetails), Error("IMAGE_HTTP_401 " + privateDetails), Error("constructor"),
    Object.assign(Error(privateDetails), { code: "ERR_TLS_" + privateDetails }),
    { message: privateDetails, code: "ENOTFOUND" }]) {
    const reply = platformImageFailure(error);
    assert.equal(reply.code, "IMAGE_OPERATION_FAILED");
    assert.equal(reply.message.includes(privateDetails), false);
  }
});
