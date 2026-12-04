-- Synthesizable IEEE VHDL-2008 RTL Core for Fraymus Hardware Singularity
-- Synchronous clock toggle, active-high reset, gate-qualified 16-bit XOR ALU.

library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;

entity fraymus_rtl_core is
    port (
        clk       : in  std_logic;
        rst       : in  std_logic;
        gate_en   : in  std_logic; -- '1' when Vg >= Vth (phi^-1 = 0.6180339887V)
        reg_a     : in  std_logic_vector(15 downto 0);
        reg_b     : in  std_logic_vector(15 downto 0);
        bus_out   : out std_logic_vector(15 downto 0);
        clk_phase : out std_logic
    );
end entity fraymus_rtl_core;

architecture rtl of fraymus_rtl_core is
    signal phase_reg : std_logic := '0';
    signal out_reg   : std_logic_vector(15 downto 0) := (others => '0');
begin
    process (clk) is
    begin
        if rising_edge(clk) then
            if rst = '1' then
                phase_reg <= '0';
                out_reg   <= (others => '0');
            else
                phase_reg <= not phase_reg;
                if gate_en = '1' then
                    out_reg <= reg_a xor reg_b;
                else
                    out_reg <= (others => '0');
                end if;
            end if;
        end if;
    end process;

    clk_phase <= phase_reg;
    bus_out   <= out_reg;
end architecture rtl;
