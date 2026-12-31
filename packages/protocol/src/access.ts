/** What a person may do with a transcript. Owners can also change who has access. */
export const ROLES = ['owner', 'edit', 'view'] as const
export type Role = (typeof ROLES)[number]

/** What everyone who has the link may do. */
export const LINK_ROLES = ['edit', 'view', 'none'] as const
export type LinkRole = (typeof LINK_ROLES)[number]

export const isRole = (value: unknown): value is Role => ROLES.includes(value as Role)
export const isLinkRole = (value: unknown): value is LinkRole => LINK_ROLES.includes(value as LinkRole)

export interface Access {
  role: Role
  linkRole: LinkRole
}
