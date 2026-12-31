import { z } from "zod";

/** The longest secret a payload carries: past every password the policy takes, so a long one is refused in its words. */
const SECRET_MAX = 1024;
export const PasswordInputSchema = z.string().min(1).max(SECRET_MAX);

/** The admin's own password, for one who signed in on their device a while ago. */
export const AskedAgainSchema = PasswordInputSchema.optional();
