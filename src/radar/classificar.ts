export type Eixo = "HIBRIDO_TI_AMBIENTAL" | "TI_DADOS" | "AMBIENTAL_CAATINGA" | "OUTROS";
export type Modalidade = "PJ" | "PF_BOLSA_DTI" | "INDEFINIDO";

const AMBIENTAL =
  /(caatinga|semi[aá]rido|icmbio|conserva[cç]|biodiversidade|ambiental|flora|fauna|restaura|manejo|socioambiental|geoprocessamento|fundo de pasto|agroecolog|meliponicult|bioma|clim[aá]tic)/;
const TECNOLOGIA =
  /(\bdados\b|\betl\b|software|sistema|\bweb\b|\bapi\b|postgresql|python|dashboard|painel|transforma[cç][aã]o digital|\btdic\b|\btic\b|intelig[eê]ncia artificial|plataforma digital|banco de dados|desenvolvimento de aplica)/;
const PJ = /(pessoa jur[ií]dica|\bpj\b|cnpj|cota[cç][aã]o|carta[- ]?convite|sele[cç][aã]o p[uú]blica|empresa|termo de refer[eê]ncia|\btdr\b|consultoria)/;
const BOLSA = /(bolsa|bolsista|\bdti\b)/;

export function classificarTexto(titulo: string, trecho: string): { eixo: Eixo; modalidade: Modalidade; relevante: boolean } {
  const texto = `${titulo} ${trecho}`.toLowerCase();
  const temAmbiental = AMBIENTAL.test(texto);
  const temTecnologia = TECNOLOGIA.test(texto);

  let eixo: Eixo = "OUTROS";
  if (temAmbiental && temTecnologia) eixo = "HIBRIDO_TI_AMBIENTAL";
  else if (temTecnologia) eixo = "TI_DADOS";
  else if (temAmbiental) eixo = "AMBIENTAL_CAATINGA";

  const modalidade: Modalidade = PJ.test(texto) ? "PJ" : BOLSA.test(texto) ? "PF_BOLSA_DTI" : "INDEFINIDO";
  return { eixo, modalidade, relevante: temAmbiental || temTecnologia };
}

/** Pontuação simples para ordenar o boletim: eixo híbrido e PJ primeiro. */
export function pontuar(eixo: Eixo, modalidade: Modalidade): number {
  const porEixo: Record<Eixo, number> = { HIBRIDO_TI_AMBIENTAL: 40, TI_DADOS: 28, AMBIENTAL_CAATINGA: 24, OUTROS: 0 };
  const porModalidade: Record<Modalidade, number> = { PJ: 15, PF_BOLSA_DTI: 8, INDEFINIDO: 4 };
  return porEixo[eixo] + porModalidade[modalidade];
}
