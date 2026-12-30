import type { UserPermissions } from '@vigiarr/shared';

export type NavId = 'inicio' | 'energia' | 'multimedia' | 'servidor' | 'docker' | 'avisos' | 'ajustes' | 'mas' | 'luces' | 'persianas' | 'clima' | 'seguridad' | 'detecciones';

/** Sections that only make sense if something is connected (reported by /api/features). */
export type Feature = 'docker' | 'servidor' | 'casa' | 'multimedia';

export interface NavItem {
  id: NavId;
  /** Key in the `nav` namespace (locales/<lang>/nav.json); the text is translated at render time: `t(item.labelKey)`. */
  labelKey: string;
  icon: string;
  path: string;
  /** Destination when the item is clicked, if it differs from `path` (which decides whether the section is active). */
  to?: string;
  adminOnly?: boolean;
  /** Hidden while that connection does not exist or does not respond. */
  needs?: Feature;
  /** Appears in the side menu (web). */
  rail: boolean;
  /** Appears in the mobile bar. */
  mobile: boolean;
  /** "Home" group of the side menu: accordion, collapsed by default. */
  group?: 'tipo';
  /** Sub-sections (shown in the expanded side menu when the section is open). */
  children?: { labelKey: string; path: string; icon: string; end?: boolean; adminOnly?: boolean }[];
}

// Chat will come in a later phase.
export const NAV_ITEMS: NavItem[] = [
  { id: 'inicio', labelKey: 'items.home', icon: 'home', path: '/', rail: true, mobile: true },
  { id: 'multimedia', needs: 'multimedia', labelKey: 'items.media', icon: 'movie', path: '/multimedia', rail: true, mobile: true },
  {
    id: 'servidor', needs: 'servidor',
    labelKey: 'items.server',
    icon: 'dns',
    path: '/servidor',
    rail: true,
    mobile: false,
    children: [
      { labelKey: 'children.server.summary', path: '/servidor', icon: 'monitoring', end: true },
      { labelKey: 'children.server.disks', path: '/servidor/discos', icon: 'hard_drive' },
      { labelKey: 'children.server.monitors', path: '/servidor/monitores', icon: 'language' },
    ],
  },
  {
    id: 'docker', needs: 'docker',
    labelKey: 'items.docker',
    icon: 'docker',
    path: '/docker',
    to: '/docker/contenedores',
    rail: true,
    mobile: false,
    children: [
      { labelKey: 'children.docker.containers', path: '/docker/contenedores', icon: 'deployed_code' },
      { labelKey: 'children.docker.projects', path: '/docker/proyectos', icon: 'folder_code', adminOnly: true },
      { labelKey: 'children.docker.deploys', path: '/docker/despliegues', icon: 'rocket_launch', adminOnly: true },
      { labelKey: 'children.docker.space', path: '/docker/espacio', icon: 'donut_large', adminOnly: true },
      { labelKey: 'children.docker.networks', path: '/docker/redes', icon: 'lan', adminOnly: true },
    ],
  },
  { id: 'avisos', labelKey: 'items.alerts', icon: 'notifications', path: '/avisos', rail: true, mobile: false },
  { id: 'energia', needs: 'casa', labelKey: 'items.energy', icon: 'bolt', path: '/casa/energia', rail: true, mobile: true, group: 'tipo' },
  { id: 'luces', needs: 'casa', labelKey: 'items.lights', icon: 'lightbulb', path: '/casa/luces', rail: true, mobile: false, group: 'tipo' },
  { id: 'persianas', needs: 'casa', labelKey: 'items.blinds', icon: 'blinds', path: '/casa/persianas', rail: true, mobile: false, group: 'tipo' },
  { id: 'clima', needs: 'casa', labelKey: 'items.climate', icon: 'device_thermostat', path: '/casa/clima', rail: true, mobile: false, group: 'tipo' },
  { id: 'seguridad', needs: 'casa', labelKey: 'items.security', icon: 'shield', path: '/casa/seguridad', rail: true, mobile: true, group: 'tipo' },
  { id: 'detecciones', needs: 'casa', labelKey: 'items.detections', icon: 'video_library', path: '/casa/detecciones', rail: true, mobile: false, group: 'tipo' },
  { id: 'mas', labelKey: 'items.more', icon: 'grid_view', path: '/mas', rail: false, mobile: true },
  {
    id: 'ajustes',
    labelKey: 'items.settings',
    icon: 'settings',
    path: '/ajustes',
    adminOnly: true,
    rail: true,
    mobile: false,
    children: [
      { labelKey: 'children.settings.connections', path: '/ajustes/conexiones', icon: 'hub' },
      { labelKey: 'children.settings.media', path: '/ajustes/multimedia', icon: 'movie' },
      { labelKey: 'children.settings.home', path: '/ajustes/casa', icon: 'home_app_logo' },
      { labelKey: 'children.settings.automations', path: '/ajustes/automatizaciones', icon: 'auto_mode' },
      { labelKey: 'children.settings.alerts', path: '/ajustes/alertas', icon: 'notifications_active' },
      { labelKey: 'children.settings.users', path: '/ajustes/usuarios', icon: 'group' },
      { labelKey: 'children.settings.appearance', path: '/ajustes/apariencia', icon: 'palette' },
      { labelKey: 'children.settings.server', path: '/ajustes/servidor', icon: 'dns' },
    ],
  },
];

/** Order of the mobile bar. */
const MOBILE_ORDER: NavId[] = ['inicio', 'energia', 'seguridad', 'multimedia', 'docker', 'servidor', 'mas'];

/** `features` not loaded yet (or could not be loaded): show everything, so a one-off failure does not hide the menu. */
export const visibleItems = (
  isAdmin: boolean,
  where: 'rail' | 'mobile',
  features?: Record<Feature, boolean>,
  permissions?: UserPermissions | null,
) => {
  const allowedMods = !isAdmin && permissions?.modules ? new Set(permissions.modules) : null;
  const effectiveCasa = features?.casa !== false && (!allowedMods || allowedMods.has('casa'));
  const homelabMobile = where === 'mobile' && features !== undefined && !effectiveCasa;
  const list = NAV_ITEMS.filter((i) => {
    const promoted = homelabMobile && (i.id === 'docker' || i.id === 'servidor');
    const permOk = !i.needs || !allowedMods || allowedMods.has(i.needs);
    return (i[where] || promoted) && (!i.adminOnly || isAdmin) && (!i.needs || !features || features[i.needs]) && permOk;
  });
  return where === 'mobile' ? list.sort((a, b) => MOBILE_ORDER.indexOf(a.id) - MOBILE_ORDER.indexOf(b.id)) : list;
};
