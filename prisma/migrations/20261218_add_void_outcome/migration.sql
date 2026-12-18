-- Void outcome for postponed/abandoned/cancelled fixtures.
-- Existing pending/won/lost records are unchanged.
ALTER TYPE "OutcomeStatus" ADD VALUE IF NOT EXISTS 'void';
