import { useState } from "react";
import { byName } from "@/client/lib/naturalOrder";
import { Link } from "@tanstack/react-router";
import {
  BuildingsIcon as Building2,
  CaretUpDownIcon as ChevronsUpDown,
  CheckIcon as Check,
  GearSixIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { authClient } from "@/client/auth-client";
import { useActiveOrganization } from "@/client/hooks/useActiveOrganization";
import { useSetActiveOrganization } from "@/client/hooks/useSetActiveOrganization";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/client/components/ui/dropdown-menu";

/**
 * The active organization at the top of the sidebar. For someone in several,
 * a menu that switches to another. For someone in only this one (everyone on
 * a self-hosted Gateway) there is nothing to switch, so it doesn't look like
 * it: an owner or admin gets a link to Workspace settings, a member the name
 * alone. OpenSEO's project switcher (`.o-switcher`): a raised face that leads
 * the sidebar, the workspace's first letter on a tile (a workspace has no
 * domain, so no favicon), and the name in semibold, wrapping up to three lines
 * rather than being cut. The workspace's settings (Workspace settings) are the
 * menu's first action, for an owner or admin.
 */
export function OrganizationSwitcher({
  signedIn,
  canManage,
  onCloseDrawer,
}: {
  /** The session is confirmed, so the active organization can load. */
  signedIn: boolean;
  /** An owner or admin: the menu, or the name itself, leads to Workspace settings. */
  canManage: boolean;
  onCloseDrawer?: () => void;
}) {
  const { data: organizations, isPending: isListPending } =
    authClient.useListOrganizations();
  const { data: activeOrganization, isPending } = useActiveOrganization({
    enabled: signedIn,
  });
  const setActiveOrganization = useSetActiveOrganization();
  const [isSwitching, setIsSwitching] = useState(false);
  // With one organization the page lists only it. Someone with none is sent
  // there by the home page, so the way in stays.
  const showAllOrganizations = organizations?.length !== 1;

  if (isPending) {
    // The loaded switcher's box: the tile and a name line, the height of a
    // name on one or two lines, so those don't move the nav when the
    // organization arrives. A three-line name still grows it, as in OpenSEO.
    return (
      <div className="o-switcher" aria-busy>
        <span className="o-ghost o-switcher-mark" />
        <span className="o-switcher-text">
          <span className="flex h-5 items-center">
            <span className="o-ghost" style={{ width: 112, height: 10 }} />
          </span>
        </span>
      </div>
    );
  }

  const handleSelect = async (organizationId: string) => {
    onCloseDrawer?.();
    if (isSwitching || organizationId === activeOrganization?.id) return;
    setIsSwitching(true);
    const error = await setActiveOrganization(organizationId);
    setIsSwitching(false);
    if (error) toast.error(error);
  };

  const label = (
    <>
      {activeOrganization ? (
        <WorkspaceMark name={activeOrganization.name} />
      ) : null}
      <span className="o-switcher-text">
        <span className="o-switcher-name">
          {activeOrganization?.name ?? "Select organization"}
        </span>
      </span>
    </>
  );

  // In only this organization, or the list hasn't arrived to say. The arrows'
  // width stays empty, so a long name wraps the same if they appear.
  const isOnlyOrganization =
    organizations?.length === 1 &&
    organizations[0]?.id === activeOrganization?.id;
  if (
    activeOrganization &&
    (isOnlyOrganization || (!organizations && isListPending))
  ) {
    const arrowsSpace = <span className="size-4 flex-none" aria-hidden />;
    return isOnlyOrganization && canManage ? (
      <Link
        to="/admin/general"
        onClick={onCloseDrawer}
        aria-label={`${activeOrganization.name}, Workspace settings`}
        className="o-switcher"
      >
        {label}
        {arrowsSpace}
      </Link>
    ) : (
      <div className="o-switcher">
        {label}
        {arrowsSpace}
      </div>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Switch organization"
        disabled={isSwitching}
        className="o-switcher disabled:opacity-60"
      >
        {label}
        <ChevronsUpDown className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-(--anchor-width)">
        {organizations && organizations.length > 0 ? (
          <>
            {byName(organizations).map((organization) => (
              <DropdownMenuItem
                key={organization.id}
                disabled={isSwitching}
                onClick={() => void handleSelect(organization.id)}
              >
                <span className="truncate">{organization.name}</span>
                {organization.id === activeOrganization?.id ? (
                  <Check className="ml-auto" />
                ) : null}
              </DropdownMenuItem>
            ))}
            {showAllOrganizations || canManage ? (
              <DropdownMenuSeparator />
            ) : null}
          </>
        ) : null}
        {canManage ? (
          <DropdownMenuItem
            render={<Link to="/admin/general" onClick={onCloseDrawer} />}
          >
            <GearSixIcon />
            Workspace settings
          </DropdownMenuItem>
        ) : null}
        {showAllOrganizations ? (
          <DropdownMenuItem
            render={<Link to="/organizations" onClick={onCloseDrawer} />}
          >
            <Building2 />
            All organizations
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The workspace's first letter on the switcher's tile. */
function WorkspaceMark({ name }: { name: string }) {
  return (
    <span className="o-switcher-mark" aria-hidden>
      {Array.from(name.trim())[0] ?? ""}
    </span>
  );
}
