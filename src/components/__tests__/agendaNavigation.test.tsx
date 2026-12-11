// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as prefetchViews from "../../utils/prefetchViews";
import { Navbar } from "../Navbar";
import { AgendaToolbar } from "../AgendaToolbar";

afterEach(cleanup);
const props = {
  currentView: "calendar" as const,
  onViewChange: vi.fn(),
  onNewReservation: vi.fn(),
  onOpenImportExport: vi.fn(),
  totalReservas: 0,
  conflictsCount: 0,
};

it("returns to the last agenda presentation after visiting another section", () => {
  const change = vi.fn();
  const { rerender } = render(
    <Navbar {...props} currentView="mobile" onViewChange={change} />,
  );
  rerender(<Navbar {...props} currentView="ratings" onViewChange={change} />);
  fireEvent.click(
    within(screen.getByLabelText("Navegación principal")).getByRole("button", {
      name: "Agenda",
    }),
  );
  expect(change).toHaveBeenLastCalledWith("mobile");
});

it("keeps mobile sections in a modal and closes it after choosing a section", () => {
  const change = vi.fn();
  render(<Navbar {...props} onViewChange={change} />);
  fireEvent.click(screen.getByRole("button", { name: "Más" }));
  const drawer = screen.getByRole("dialog", {
    name: "Navegación y herramientas",
  });
  fireEvent.click(
    within(drawer).getByRole("button", { name: "Administración" }),
  );
  expect(change).toHaveBeenCalledWith("admin");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens the space directory from the desktop menu and marks its active section", () => {
  const change = vi.fn();
  const { rerender } = render(<Navbar {...props} isSidebarHidden={false} onViewChange={change} />);
  fireEvent.click(within(screen.getByLabelText("Navegación principal")).getByRole("button", { name: "Espacios" }));
  expect(change).toHaveBeenCalledWith("spaces");
  rerender(<Navbar {...props} currentView="spaces" isSidebarHidden={false} onViewChange={change} />);
  expect(within(screen.getByLabelText("Navegación principal")).getByRole("button", { name: "Espacios" }).getAttribute("aria-current")).toBe("page");
});

it("opens the space directory from the mobile Más menu and closes the drawer", () => {
  const change = vi.fn();
  render(<Navbar {...props} onViewChange={change} />);
  fireEvent.click(screen.getByRole("button", { name: "Más" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Navegación y herramientas" })).getByRole("button", { name: "Espacios" }));
  expect(change).toHaveBeenCalledWith("spaces");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("exposes bulk deletion only inside tools and only when the parent authorizes it", () => {
  const remove = vi.fn();
  const { rerender } = render(<Navbar {...props} onDeleteDay={remove} />);
  expect(
    screen.queryByRole("button", { name: "Eliminar reservas de un día" }),
  ).toBeNull();
  fireEvent.click(screen.getByLabelText("Menú de herramientas del sistema"));
  fireEvent.click(
    screen.getByRole("button", { name: "Eliminar reservas de un día" }),
  );
  expect(remove).toHaveBeenCalledOnce();
  rerender(<Navbar {...props} />);
  fireEvent.click(screen.getByLabelText("Menú de herramientas del sistema"));
  expect(
    screen.queryByRole("button", { name: "Eliminar reservas de un día" }),
  ).toBeNull();
});

it("maps the legacy daily presentation to Día and delegates view changes", () => {
  const change = vi.fn();
  render(
    <AgendaToolbar
      view="daily"
      onViewChange={change}
      summary="3 reservas"
      filtersOpen={false}
      hasActiveFilters={false}
      onToggleFilters={vi.fn()}
    />,
  );
  expect(
    screen.getByRole("button", { name: "Día" }).getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Lista" }));
  expect(change).toHaveBeenCalledWith("mobile");
});

it("opens authorized daily deletion from mobile tools and closes the drawer", () => {
  const remove = vi.fn();
  const { rerender } = render(<Navbar {...props} onDeleteDay={remove} />);
  fireEvent.click(screen.getByRole('button', { name: 'Más' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Navegación y herramientas' })).getByRole('button', { name: 'Eliminar reservas de un día' }));
  expect(remove).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
  rerender(<Navbar {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Más' }));
  expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Eliminar reservas de un día' })).toBeNull();
});

it("keeps conflicts reachable without a scheduling-overlap badge", () => {
  const change = vi.fn();
  render(<Navbar {...props} isSidebarHidden={false} conflictsCount={0} onViewChange={change} />);
  const navigation = within(screen.getByLabelText("Navegaci\u00f3n principal"));
  fireEvent.click(navigation.getByRole("button", { name: "Conflictos" }));
  expect(change).toHaveBeenCalledExactlyOnceWith("conflicts");
});

it("groups export tools and keeps deletion separate from document generation", () => {
  const createFromText = vi.fn();
  const exportSchedule = vi.fn();
  render(<Navbar {...props} onOpenQuickRequest={createFromText} onOpenFilteredSchedule={exportSchedule} onDeleteDay={vi.fn()} />);
  fireEvent.click(screen.getByLabelText("Menú de herramientas del sistema"));
  const documents = within(screen.getByRole("region", { name: "Documentos" }));
  expect(documents.queryByRole("button", { name: "Eliminar reservas de un día" })).toBeNull();
  expect(within(screen.getByRole("region", { name: "Eliminar reservas" })).getByRole("button", { name: "Eliminar reservas de un día" })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Datos" })).getByRole("button", { name: "Importar, exportar y respaldos" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Crear desde texto / IA" })).toBeNull();
  fireEvent.click(documents.getByRole("button", { name: "Generar planilla filtrada" }));
  expect(exportSchedule).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByLabelText("Crear reserva rápida pegando texto o correo con IA"));
  expect(createFromText).toHaveBeenCalledOnce();
});

it("provides one month control and filters in the agenda toolbar", () => {
  const back = vi.fn();
  const filters = vi.fn();
  render(<AgendaToolbar view="timeline" onViewChange={vi.fn()} summary="3 reservas" filtersOpen={false} hasActiveFilters activeFiltersCount={2} onToggleFilters={filters} onBackToMonth={back} />);
  expect(screen.getAllByRole("button", { name: "Mes" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Mes" }));
  expect(back).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Generar planilla" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Filtros/ }));
  expect(filters).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("2 filtros activos")).toBeTruthy();
});

it("prefetches views and auxiliary modals on hover and focus in Navbar and AgendaToolbar", () => {
  const spy = vi.spyOn(prefetchViews, "prefetchTarget").mockImplementation(() => {});
  render(
    <>
      <Navbar
        {...props}
        onOpenQuickRequest={vi.fn()}
        onOpenPrintModal={vi.fn()}
        onOpenFilteredSchedule={vi.fn()}
        onOpenGmailDispatch={vi.fn()}
      />
      <AgendaToolbar
        view="calendar"
        onViewChange={vi.fn()}
        summary="0 reservas"
        filtersOpen={false}
        hasActiveFilters={false}
        onToggleFilters={vi.fn()}
        onOpenAvailability={vi.fn()}
      />
    </>,
  );

  const mainNav = within(screen.getByLabelText("Navegación principal"));
  fireEvent.mouseEnter(mainNav.getByRole("button", { name: "Espacios" }));
  fireEvent.focus(mainNav.getByRole("button", { name: "Administración" }));
  fireEvent.mouseEnter(screen.getByRole("button", { name: "Día" }));
  fireEvent.focus(screen.getByRole("button", { name: "Lista" }));
  fireEvent.mouseEnter(screen.getByRole("button", { name: "Ver disponibilidad" }));
  fireEvent.focus(screen.getByLabelText("Crear reserva rápida pegando texto o correo con IA"));

  expect(spy).toHaveBeenCalledWith("spaces");
  expect(spy).toHaveBeenCalledWith("admin");
  expect(spy).toHaveBeenCalledWith("timeline");
  expect(spy).toHaveBeenCalledWith("mobile");
  expect(spy).toHaveBeenCalledWith("SpaceAvailabilityModal");
  expect(spy).toHaveBeenCalledWith("QuickRequestCreatorModal");

  fireEvent.click(screen.getByLabelText("Menú de herramientas del sistema"));
  fireEvent.mouseEnter(screen.getByRole("button", { name: "Importar, exportar y respaldos" }));
  fireEvent.focus(screen.getByRole("button", { name: "Imprimir agenda diaria" }));
  fireEvent.mouseEnter(screen.getByRole("button", { name: "Generar planilla filtrada" }));
  fireEvent.focus(screen.getByRole("button", { name: "Preparar envío por Gmail" }));

  expect(spy).toHaveBeenCalledWith("ImportExportModal");
  expect(spy).toHaveBeenCalledWith("PrintScheduleModal");
  expect(spy).toHaveBeenCalledWith("FilteredScheduleModal");
  expect(spy).toHaveBeenCalledWith("GmailDispatchModal");
  spy.mockRestore();
});

it("respects navigator.connection.saveData in scheduleIdlePrefetch and deduplicates prefetchTarget", () => {
  const originalNav = navigator as Navigator & { connection?: { saveData?: boolean } };
  const originalConnection = originalNav.connection;
  Object.defineProperty(originalNav, "connection", {
    configurable: true,
    value: { saveData: true },
  });
  const timeoutSpy = vi.spyOn(window, "setTimeout");
  const cancel = prefetchViews.scheduleIdlePrefetch(["daily", "spaces"], 100);
  expect(timeoutSpy).not.toHaveBeenCalled();
  cancel();

  Object.defineProperty(originalNav, "connection", {
    configurable: true,
    value: originalConnection,
  });
  timeoutSpy.mockRestore();
});
