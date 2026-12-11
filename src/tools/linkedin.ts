/**
 * LinkedIn-specific tools.
 *
 * Follower demographics exist for organization pages only: organization_id is
 * the placement id returned by profiles_placements.
 */

import { profileNetworkTool } from "./profile-network.js";

export const handleLinkedinAudienceDemographics = profileNetworkTool(
  "linkedin_audience_demographics",
  "linkedin",
  "audience_demographics",
  { required: ["organization_id", "breakdown"] }
);
