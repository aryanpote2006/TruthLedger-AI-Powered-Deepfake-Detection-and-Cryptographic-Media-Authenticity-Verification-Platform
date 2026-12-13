import { expect } from "chai";
import { ethers } from "hardhat";

describe("TruthLedgerRegistry", function () {
  it("deploys with owner, authorized registrar, open registration, and zero records", async function () {
    const [owner] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");
    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    expect(await contract.owner()).to.equal(owner.address);
    expect(await contract.openRegistration()).to.equal(true);
    expect(await contract.isAuthorizedRegistrar(owner.address)).to.equal(true);
    expect(await contract.totalRegistered()).to.equal(0n);
  });

  it("rejects zero address initialOwner and zero address registrar authorization", async function () {
    const [owner] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");

    await expect(Factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(
      Factory,
      "OwnableInvalidOwner"
    );

    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    await expect(
      contract.setAuthorizedRegistrar(ethers.ZeroAddress, true)
    ).to.be.revertedWithCustomError(contract, "ZeroAddressNotAllowed");
  });

  it("registers a SHA-256 fingerprint, emits FingerprintRegistered, and verifies it on-chain", async function () {
    const [owner, user] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");
    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    const digest = ethers.sha256(ethers.toUtf8Bytes("authentic-sample-media-bytes"));
    const tx = await contract.connect(user).registerFingerprint(digest, "IMAGE", "media-001");
    const receipt = await tx.wait();
    expect(receipt?.status).to.equal(1);

    await expect(tx)
      .to.emit(contract, "FingerprintRegistered")
      .withArgs(digest, user.address, (v: bigint) => v > 0n, "IMAGE", "media-001");

    const [exists, registrar, timestamp, modality, mediaRefId] = await contract.verifyFingerprint(digest);
    expect(exists).to.equal(true);
    expect(registrar).to.equal(user.address);
    expect(timestamp).to.be.gt(0n);
    expect(modality).to.equal("IMAGE");
    expect(mediaRefId).to.equal("media-001");
    expect(await contract.totalRegistered()).to.equal(1n);
    expect(await contract.hashAtIndex(0)).to.equal(digest);
  });

  it("enforces allowlisted registrar access control when openRegistration is disabled", async function () {
    const [owner, allowlisted, unauthorized] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");
    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    await expect(contract.connect(unauthorized).setOpenRegistration(false)).to.be.revertedWithCustomError(
      contract,
      "OwnableUnauthorizedAccount"
    );
    await expect(
      contract.connect(unauthorized).setAuthorizedRegistrar(allowlisted.address, true)
    ).to.be.revertedWithCustomError(contract, "OwnableUnauthorizedAccount");

    await expect(contract.setOpenRegistration(false))
      .to.emit(contract, "OpenRegistrationUpdated")
      .withArgs(false);
    await expect(contract.setAuthorizedRegistrar(allowlisted.address, true))
      .to.emit(contract, "RegistrarAuthorizationUpdated")
      .withArgs(allowlisted.address, true);

    const digest1 = ethers.sha256(ethers.toUtf8Bytes("restricted-media-1"));
    await expect(
      contract.connect(unauthorized).registerFingerprint(digest1, "IMAGE", "media-unauth")
    )
      .to.be.revertedWithCustomError(contract, "UnauthorizedRegistrar")
      .withArgs(unauthorized.address);

    await expect(contract.connect(allowlisted).registerFingerprint(digest1, "IMAGE", "media-allow")).to.emit(
      contract,
      "FingerprintRegistered"
    );
  });

  it("rejects duplicate fingerprint registration, zero hashes, invalid modality, and invalid mediaRefId", async function () {
    const [owner] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");
    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    await expect(
      contract.registerFingerprint(ethers.ZeroHash, "IMAGE", "bad")
    ).to.be.revertedWithCustomError(contract, "ZeroHashNotAllowed");

    const digest = ethers.sha256(ethers.toUtf8Bytes("unique-file"));
    await expect(
      contract.registerFingerprint(digest, "", "media-002")
    ).to.be.revertedWithCustomError(contract, "InvalidModality");
    await expect(
      contract.registerFingerprint(digest, "TOO_LONG_MODALITY_STRING", "media-002")
    ).to.be.revertedWithCustomError(contract, "InvalidModality");
    await expect(
      contract.registerFingerprint(digest, "VIDEO", "")
    ).to.be.revertedWithCustomError(contract, "InvalidMediaRefId");
    await expect(
      contract.registerFingerprint(digest, "VIDEO", "x".repeat(129))
    ).to.be.revertedWithCustomError(contract, "InvalidMediaRefId");

    await contract.registerFingerprint(digest, "VIDEO", "media-002");

    await expect(
      contract.registerFingerprint(digest, "VIDEO", "media-002-dup")
    ).to.be.revertedWithCustomError(contract, "FingerprintAlreadyRegistered");
  });

  it("enforces owner-only pause and unpause emergency halt", async function () {
    const [owner, attacker] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("TruthLedgerRegistry");
    const contract = await Factory.deploy(owner.address);
    await contract.waitForDeployment();

    await expect(contract.connect(attacker).pause()).to.be.revertedWithCustomError(
      contract,
      "OwnableUnauthorizedAccount"
    );

    await contract.pause();
    const digest = ethers.sha256(ethers.toUtf8Bytes("paused-file"));
    await expect(
      contract.registerFingerprint(digest, "AUDIO", "media-paused")
    ).to.be.revertedWithCustomError(contract, "EnforcedPause");

    await contract.unpause();
    await contract.registerFingerprint(digest, "AUDIO", "media-resumed");
    expect(await contract.totalRegistered()).to.equal(1n);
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
