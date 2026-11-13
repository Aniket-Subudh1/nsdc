import { PortalSWRProvider } from "@/lib/client/swr";

<<<<<<< Updated upstream
export default function AdminPortalLayout({ children }: { children: React.ReactNode }) {
  return <PortalSWRProvider>{children}</PortalSWRProvider>;
}
=======
import { ADMIN_SIDEBAR_LINKS } from "@/constants/sidebar";

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <SidebarDemo
      links={ADMIN_SIDEBAR_LINKS}
    > 
      {children}
    </SidebarDemo>
  );
}
>>>>>>> Stashed changes
