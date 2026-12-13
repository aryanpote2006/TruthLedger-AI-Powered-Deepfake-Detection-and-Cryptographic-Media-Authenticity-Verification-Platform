-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "BlockchainStatus" ADD VALUE 'SUBMITTED';
ALTER TYPE "BlockchainStatus" ADD VALUE 'CONFIRMING';
ALTER TYPE "BlockchainStatus" ADD VALUE 'REVERTED';
ALTER TYPE "BlockchainStatus" ADD VALUE 'UNKNOWN';
ALTER TYPE "BlockchainStatus" ADD VALUE 'REORGED';

-- AlterTable
ALTER TABLE "BlockchainRecord" ADD COLUMN     "blockHash" TEXT,
ADD COLUMN     "confirmations" INTEGER,
ADD COLUMN     "effectiveGasPrice" TEXT,
ADD COLUMN     "eventVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "failureCode" TEXT,
ADD COLUMN     "gasUsed" TEXT,
ADD COLUMN     "lastVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "reconciledAt" TIMESTAMP(3),
ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "verificationStatus" TEXT;
