-- Where the sign-up came from (UTM tags of the first link opened). Nullable: existing users stay null.
ALTER TABLE "User" ADD COLUMN "utmSource" TEXT,
ADD COLUMN "utmMedium" TEXT,
ADD COLUMN "utmCampaign" TEXT;
