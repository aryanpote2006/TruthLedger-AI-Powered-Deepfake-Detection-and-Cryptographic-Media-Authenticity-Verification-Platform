import { expect } from "chai";
import { ethers } from "hardhat";

describe("TruthLedgerRegistry", function () {
  it("deploys with owner and zero initial records", async function () {
    const [owner] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");
    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    expect(await contract.owner()).to.equal(owner.address);
    expect(await contract.totalRegistered()).to.equal(0n);
  });

  it("registers a SHA-256 fingerprint and verifies it on-chain", async function () {
    const [owner, user] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");
    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    const digest = ethers.sha256(ethers.toUtf8Bytes("authentic-sample-media-bytes"));
    const tx = await contract.connect(user).registerFingerprint(digest, "IMAGE", "media-001");
    const receipt = await tx.wait();
    expect(receipt?.status).to.equal(1);

    const [exists, registrar, timestamp, modality, mediaRefId] = await contract.verifyFingerprint(digest);
    expect(exists).to.equal(true);
    expect(registrar).to.equal(user.address);
    expect(timestamp).to.be.gt(0n);
    expect(modality).to.equal("IMAGE");
    expect(mediaRefId).to.equal("media-001");
    expect(await contract.totalRegistered()).to.equal(1n);
  });

  it("rejects duplicate fingerprint registration and zero hashes", async function () {
    const [owner] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");
    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    await expect(
      contract.registerFingerprint(ethers.ZeroHash, "IMAGE", "bad")
    ).to.be.revertedWithCustomError(contract, "ZeroHashNotAllowed");

    const digest = ethers.sha256(ethers.toUtf8Bytes("unique-file"));
    await contract.registerFingerprint(digest, "VIDEO", "media-002");

    await expect(
      contract.registerFingerprint(digest, "VIDEO", "media-002-dup")
    ).to.be.revertedWithCustomError(contract, "FingerprintAlreadyRegistered");
  });

  it("detects fingerprint mismatches via compareFingerprint", async function () {
    const [owner] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");
    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    const original = ethers.sha256(ethers.toUtf8Bytes("original-file-v1"));
    const tampered = ethers.sha256(ethers.toUtf8Bytes("original-file-v2"));
    await contract.registerFingerprint(original, "AUDIO", "media-003");

    const [matchedSame, subReg1, expReg1] = await contract.compareFingerprint(original, original);
    expect(matchedSame).to.equal(true);
    expect(subReg1).to.equal(true);
    expect(expReg1).to.equal(true);

    const [matchedDiff, subReg2, expReg2] = await contract.compareFingerprint(tampered, original);
    expect(matchedDiff).to.equal(false);
    expect(subReg2).to.equal(false);
    expect(expReg2).to.equal(true);
  });
});
