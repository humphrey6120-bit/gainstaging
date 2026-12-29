// Gain Staging: presets. Son CONFIGURACIÓN, no lógica: se pueden cambiar aquí sin tocar logic.js.
// Valores de partida del diseño (no mediciones de la sesión): confirmarlos con material real.
//
// Descartado (2026-11-26): "primer instrumento a -10 dBFS", porque depende de cómo se organice la sesión.
// "bateria_pico_inicial_dBFS" se guarda pero hoy no se usa: es igual que la referencia común
// y el add-on no sabe qué pistas son batería.

const GS_CONFIG = {
  common: {
    referencia_pico_dBFS: -10,
    tolerancia_dB: 3,
    // Semáforo: verde por debajo de -6 dBFS, ámbar de -6 a -3, rojo desde -3.
    semaforo_ambar_dBFS: -6,
    semaforo_rojo_dBFS: -3,
    snr_minima_para_subir_dB: 45,
    vu_referencia_dBFS: -18,
    techo_pico_dBFS: -6,
    // Rango del trim de entrada de LUNA (Mixing in LUNA, fila Utility).
    trim_min_dB: -144,
    trim_max_dB: 12,
  },
  // Preset "Personalizado": valores de partida y límites de cada campo [mín, máx]. El usuario los cambia
  // en la pantalla y se guardan en este equipo. El máster se evalúa como headroom total (como Estándar).
  custom: {
    defaults: { pista_pico_objetivo_dBFS: -14, tolerancia_dB: 3, headroom_total_min_dB: 10, headroom_total_max_dB: 15, bus_headroom_dB: 3 },
    limits: { pista_pico_objetivo_dBFS: [-30, -3], tolerancia_dB: [0.5, 6], headroom_total_min_dB: [1, 24], headroom_total_max_dB: [2, 30], bus_headroom_dB: [0, 12] },
  },
  presets: [
    {
      id: 'trim',
      nameKey: 'presetTrim',
      pista_pico_objetivo_dBFS: -15,
      bus_headroom_dB: 3,
      master_limitador_reduccion_dB: 0.5,
    },
    {
      id: 'standard',
      nameKey: 'presetStandard',
      default: true,
      // -14 por pista (no la referencia común de -10), decidido 2026-11-26: con -10 por pista el bus de
      // mezcla queda en el límite de su headroom de 10 dB con una sola pista y lo pasa en cuanto suman
      // varias o el máster lleva cinta/compresión. Con -14 queda margen dentro de los 10–15 dB.
      pista_pico_objetivo_dBFS: -14,
      headroom_total_min_dB: 10,
      headroom_total_max_dB: 15,
    },
    {
      // Método VU con bombo y bajo (28-12-2026): la batería entera
      // con un mismo cambio hasta bombo −7 VU; bajo hasta bombo + bajo −5 VU; el resto, a 0 VU como Estándar.
      id: 'kickbass',
      nameKey: 'presetKickBass',
      pista_pico_objetivo_dBFS: -14,
      kick_vu: -7,
      kickbass_vu: -5,
      headroom_total_min_dB: 10,
      headroom_total_max_dB: 15,
    },
    {
      id: 'mixmaster',
      nameKey: 'presetMix',
      bateria_pico_inicial_dBFS: -10,
      mezcla_pico_min_dBFS: -6,
      mezcla_pico_max_dBFS: -3,
      faders_referencia: 'unidad',
    },
  ],
};

globalThis.GS_CONFIG = GS_CONFIG;
