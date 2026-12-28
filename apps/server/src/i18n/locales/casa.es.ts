import type { casa as en } from './casa.en.js';
import type { Catalog } from '../types.js';

/** Textos en español del área «casa». Mismas claves que en `casa.en.ts`. */
export const casa: Catalog<typeof en> = {
  'action.off': 'Apagar',
  'action.on': 'Encender',
  'action.toggle': 'Alternar',
  'action.brightness': 'Brillo',
  'action.color': 'Color',
  'action.up': 'Subir',
  'action.down': 'Bajar',
  'action.stop': 'Parar',
  'action.position': 'Posición',
  'action.open': 'Abrir',
  'action.close': 'Cerrar',
  'action.temperature': 'Temperatura',
  'action.mode': 'Modo',
  'action.fan': 'Ventilador',
  'action.preset': 'Preajuste',
  'action.swing': 'Lamas',
  'action.volume': 'Volumen',
  'action.activate': 'Activar',

  'garage.closed': 'cerrado',
  'garage.open': 'abierto',
  'garage.opening': 'abriendo…',
  'garage.closing': 'cerrando…',
  'garage.unavailable': 'sin conexión',

  'quick.lightsOff': 'Apagar luces',
  'quick.noneOn': 'ninguna encendida',
  'quick.on_one': '{count} encendida',
  'quick.on_other': '{count} encendidas',

  'lightsOff.wholeHouse': 'Toda la casa',
  'lightsOff.title': 'Apagar luces · {scope}',
  'lightsOff.step_one': 'Apagar {count} luz',
  'lightsOff.step_other': 'Apagar {count} luces',
  'lightsOff.result_one': '{count} apagada',
  'lightsOff.result_other': '{count} apagadas',
  'lightsOff.titleDone': 'Apagar luces · {scope} · {result}',

  'ha.noResponse': 'Home Assistant no ha respondido',
  'device.notFound': 'no encontrado',
  'energy.temp.inverterAc': 'Inversor AC',
  'energy.temp.inverterDc': 'Inversor DC',
  'energy.temp.battery': 'Batería',
};
